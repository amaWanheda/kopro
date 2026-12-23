import "server-only";

import { hashPassword } from "better-auth/crypto";
import { eq } from "drizzle-orm";

import { staffMembers, users } from "@/db/schema";
import { changePasswordSchema, newPasswordSchema, RESET_REQUESTED_MESSAGE } from "@/lib/validation/password";
import { recordAudit, recordSystemAudit } from "@/server/audit";
import { UserError } from "@/server/errors";
import type { Mailer } from "@/server/mail";

import { releaseAttempt, reserveAttempt, type LoginDeps } from "./login-attempts";
import { findValidPasswordLink, revokePasswordLinks, sendPasswordLink, type LinkSettings } from "./password-links";
import { findStaffMember, findStaffMemberByEmail, revokeSessions, upsertPasswordHash } from "./staff-members";
import type { Db } from "./types";

export type ResetRequestDeps = LoginDeps & {
  mailer: Mailer;
  settings: LinkSettings;
  /**
   * Ejecuta el envío fuera de la respuesta (`after` de Next): así el tiempo de
   * respuesta no revela si el correo existe.
   */
  defer: (task: () => Promise<void>) => void;
  onDeferredError: (error: unknown) => void;
};

/**
 * «¿Olvidaste tu contraseña?». Devuelve siempre el mismo mensaje: exista o no el
 * correo, esté desactivado o se haya alcanzado el límite. Cada solicitud cuenta
 * contra el límite por IP y por correo (no se libera como un ingreso correcto).
 */
export async function requestPasswordReset(deps: ResetRequestDeps, email: string, ip: string): Promise<string> {
  const normalized = email.trim().toLowerCase();
  const attempt = await reserveAttempt(deps, [
    { scope: "reset_ip", value: ip },
    { scope: "reset_user", value: normalized },
  ]);
  if (!attempt) return RESET_REQUESTED_MESSAGE;

  const user = await findStaffMemberByEmail(deps.db, normalized);
  if (user && user.status !== "disabled") {
    deps.defer(async () => {
      try {
        // Un invitado que aún no creó su contraseña recibe otra invitación.
        const purpose = user.status === "invited" ? "invitation" : "reset";
        await deps.db.transaction(async (tx) => {
          await recordSystemAudit(tx, {
            // El usuario puede tener varios proyectos (o todos, el superadmin).
            projectId: null,
            action: "staff.password_reset_requested",
            entityType: "staff",
            entityId: user.userId,
            after: { purpose },
          });
          await sendPasswordLink({ db: tx, mailer: deps.mailer, settings: deps.settings, now: deps.now() }, user, purpose);
        });
      } catch (error) {
        deps.onDeferredError(error);
      }
    });
  }
  return RESET_REQUESTED_MESSAGE;
}

/** El enlace venció, ya se usó o el usuario está desactivado. */
export class InvalidResetLinkError extends Error {
  constructor() {
    super("invalid password link");
    this.name = "InvalidResetLinkError";
  }
}

/** Usuario de un enlace vigente, para mostrar el formulario; o null. */
export async function getPasswordLinkUser(
  db: Db,
  token: string,
  now: Date,
): Promise<{ id: string; email: string; invited: boolean } | null> {
  const link = await findValidPasswordLink(db, token, now);
  if (!link) return null;
  const user = await findStaffMember(db, link.userId);
  if (!user || user.status === "disabled") return null;
  return { id: user.userId, email: user.email, invited: user.status === "invited" };
}

/**
 * Fija la contraseña con el enlace del correo (restablecer o invitación): usa el
 * enlace (una sola vez), cierra todas las sesiones del usuario y lo audita. El
 * llamador abre después una sesión nueva con la contraseña.
 */
export async function setNewPassword(
  deps: { db: Db; now: () => Date },
  token: string,
  input: unknown,
): Promise<{ userId: string; email: string; password: string }> {
  // Primero el formato, sin consultar la base; luego, con el correo del usuario.
  newPasswordSchema().parse(input);
  const preview = await getPasswordLinkUser(deps.db, token, deps.now());
  if (!preview) throw new InvalidResetLinkError();
  const { password } = newPasswordSchema(preview.email).parse(input);
  // Fuera de la transacción: el hash tarda (scrypt) y no debe retener bloqueos.
  const hash = await hashPassword(password);

  return deps.db.transaction(async (tx) => {
    const now = deps.now();
    const link = await findValidPasswordLink(tx, token, now, { forUpdate: true });
    if (!link) throw new InvalidResetLinkError();
    const user = await findStaffMember(tx, link.userId, { forUpdate: true });
    if (!user || user.status === "disabled") throw new InvalidResetLinkError();

    // Marca este enlace como usado y anula cualquier otro pendiente.
    await revokePasswordLinks(tx, user.userId, now);
    await upsertPasswordHash(tx, user.userId, hash, now);
    await revokeSessions(tx, user.userId);
    const invited = user.status === "invited";
    if (invited) await tx.update(staffMembers).set({ status: "active" }).where(eq(staffMembers.userId, user.userId));
    // Abrir el enlace del correo demuestra que el correo es suyo.
    await tx.update(users).set({ emailVerified: true, updatedAt: now }).where(eq(users.id, user.userId));
    await recordAudit(tx, { authUserId: user.userId }, {
      projectId: null,
      action: invited ? "staff.invitation_accepted" : "staff.password_changed",
      entityType: "staff",
      entityId: user.userId,
      after: { via: invited ? "invitation" : "reset_link" },
    });
    return { userId: user.userId, email: user.email, password };
  });
}

export const WRONG_CURRENT_PASSWORD = "La contraseña actual no es correcta.";

/**
 * «Mi cuenta»: cambia la propia contraseña pidiendo la actual y cierra las demás
 * sesiones (`changePassword` de Better Auth). Los fallos de la contraseña actual
 * cuentan contra el mismo límite del ingreso (por IP y por usuario), para que
 * una sesión robada no sirva para adivinarla.
 */
export async function changeOwnPassword(
  deps: LoginDeps & {
    /** Devuelve false si la contraseña actual no es correcta. */
    changePassword: (current: string, next: string) => Promise<boolean>;
  },
  user: { authUserId: string; email: string; projectId: string | null },
  input: unknown,
  ip: string,
): Promise<void> {
  const { current, password } = changePasswordSchema(user.email).parse(input);

  const attempt = await reserveAttempt(deps, [
    { scope: "staff_ip", value: ip },
    { scope: "staff_user", value: user.email.toLowerCase() },
  ]);
  if (!attempt) throw new UserError("Demasiados intentos. Espera unos minutos e intenta de nuevo.");
  if (!(await deps.changePassword(current, password))) {
    throw new UserError(WRONG_CURRENT_PASSWORD, "current");
  }
  await releaseAttempt(deps, attempt);
  await recordAudit(deps.db, user, {
    projectId: user.projectId,
    action: "staff.password_changed",
    entityType: "staff",
    entityId: user.authUserId,
    after: { via: "account" },
  });
}
