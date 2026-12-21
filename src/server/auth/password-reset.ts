import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { changePasswordSchema, newPasswordSchema, RESET_REQUESTED_MESSAGE } from "@/lib/validation/password";
import { recordAudit, recordSystemAudit } from "@/server/audit";
import { UserError } from "@/server/errors";
import { findStaffForPasswordReset } from "@/server/staff";

import { releaseAttempt, reserveAttempt, type LoginDeps } from "./login-attempts";
import { staffMetadataSchema } from "./staff-claims";
import { AuthProviderError } from "./supabase";
import type { Db } from "./types";

export type ResetRequestDeps = LoginDeps & {
  sendResetLink: (email: string) => Promise<void>;
  /**
   * Ejecuta el envío fuera de la respuesta (`after` de Next): así el tiempo de
   * respuesta no revela si el correo existe.
   */
  defer: (task: () => Promise<void>) => void;
  onDeferredError: (error: unknown) => void;
};

/**
 * «¿Olvidaste tu contraseña?». Devuelve siempre el mismo mensaje: exista o no el
 * correo, esté bloqueado o se haya alcanzado el límite. Cada solicitud cuenta
 * contra el límite por IP y por correo (no se libera como un ingreso correcto).
 */
export async function requestPasswordReset(
  deps: ResetRequestDeps,
  email: string,
  ip: string,
): Promise<string> {
  const normalized = email.trim().toLowerCase();
  const attempt = await reserveAttempt(deps, [
    { scope: "reset_ip", value: ip },
    { scope: "reset_user", value: normalized },
  ]);
  if (!attempt) return RESET_REQUESTED_MESSAGE;

  const user = await findStaffForPasswordReset(deps.db, normalized);
  if (user) {
    deps.defer(async () => {
      try {
        await recordSystemAudit(deps.db, {
          projectId: user.projectId,
          action: "staff.password_reset_requested",
          entityType: "staff",
          entityId: user.id,
        });
        await deps.sendResetLink(normalized);
      } catch (error) {
        deps.onDeferredError(error);
      }
    });
  }
  return RESET_REQUESTED_MESSAGE;
}

/** El enlace venció, no es de la administración o el usuario está desactivado. */
export class InvalidResetSessionError extends Error {
  constructor() {
    super("invalid reset session");
    this.name = "InvalidResetSessionError";
  }
}

/**
 * Usuario de la administración de la sesión (abierta por el enlace o en el
 * panel), o null. `invited` dice si aún no tiene contraseña (viene de una invitación).
 */
export async function getResetUser(
  supabase: SupabaseClient,
): Promise<{ id: string; email: string; invited: boolean; projectId: string | null } | null> {
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user.email) return null;
  const staff = staffMetadataSchema.safeParse(data.user.app_metadata);
  if (!staff.success) return null;
  const meta: Record<string, unknown> = data.user.app_metadata;
  return {
    id: data.user.id,
    email: data.user.email,
    invited: meta.invitation_pending === true,
    projectId: staff.data.project_id,
  };
}

/** Cambia la contraseña de la sesión y cierra todas las demás sesiones del usuario. */
async function replacePassword(supabase: SupabaseClient, password: string): Promise<void> {
  const { error } = await supabase.auth.updateUser({ password });
  if (error?.code === "same_password") {
    throw new UserError("Usa una contraseña distinta a la anterior.", "password");
  }
  if (error?.code === "weak_password") {
    throw new UserError("Esa contraseña es muy débil. Usa una más larga y difícil de adivinar.", "password");
  }
  if (error) throw new AuthProviderError("updateUser", error);

  const { error: signOutError } = await supabase.auth.signOut({ scope: "others" });
  if (signOutError) throw new AuthProviderError("signOut", signOutError);
}

/**
 * Fija la nueva contraseña del usuario de la sesión abierta por el enlace del
 * correo (restablecer o invitación), cierra sus demás sesiones y lo audita.
 */
export async function setNewPassword(
  deps: { db: Db; admin: SupabaseClient },
  supabase: SupabaseClient,
  input: unknown,
): Promise<string> {
  // Primero el formato, sin consultar a Supabase; luego, con el correo del usuario.
  newPasswordSchema().parse(input);
  const user = await getResetUser(supabase);
  if (!user) throw new InvalidResetSessionError();
  const { password } = newPasswordSchema(user.email).parse(input);

  await replacePassword(supabase, password);

  if (user.invited) {
    const { error: metaError } = await deps.admin.auth.admin.updateUserById(user.id, {
      app_metadata: { invitation_pending: false },
    });
    if (metaError) throw new AuthProviderError("updateUserById", metaError);
  }
  await recordAudit(deps.db, { authUserId: user.id }, {
    projectId: user.projectId,
    action: user.invited ? "staff.invitation_accepted" : "staff.password_changed",
    entityType: "staff",
    entityId: user.id,
    after: { via: user.invited ? "invitation" : "reset_link" },
  });
  return user.id;
}

export const WRONG_CURRENT_PASSWORD = "La contraseña actual no es correcta.";

/**
 * «Mi cuenta»: cambia la propia contraseña pidiendo la actual. Los fallos de la
 * contraseña actual cuentan contra el mismo límite del ingreso (por IP y por
 * usuario), para que una sesión robada no sirva para adivinarla.
 */
export async function changeOwnPassword(
  deps: LoginDeps & { verifyPassword: (email: string, password: string) => Promise<boolean> },
  supabase: SupabaseClient,
  input: unknown,
  ip: string,
): Promise<void> {
  changePasswordSchema().parse(input);
  const user = await getResetUser(supabase);
  if (!user) throw new InvalidResetSessionError();
  const { current, password } = changePasswordSchema(user.email).parse(input);

  const attempt = await reserveAttempt(deps, [
    { scope: "staff_ip", value: ip },
    { scope: "staff_user", value: user.email.toLowerCase() },
  ]);
  if (!attempt) throw new UserError("Demasiados intentos. Espera unos minutos e intenta de nuevo.");
  if (!(await deps.verifyPassword(user.email, current))) {
    throw new UserError(WRONG_CURRENT_PASSWORD, "current");
  }
  await releaseAttempt(deps, attempt);

  await replacePassword(supabase, password);
  await recordAudit(deps.db, { authUserId: user.id }, {
    projectId: user.projectId,
    action: "staff.password_changed",
    entityType: "staff",
    entityId: user.id,
    after: { via: "account" },
  });
}
