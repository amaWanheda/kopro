import { hashPassword } from "better-auth/crypto";

import type { LoginRole } from "@/config/roles";
import { accounts, staffMembers, staffProjectAccess, users } from "@/db/schema";
import { createAuth } from "@/server/auth/better-auth";
import type { LinkSettings } from "@/server/auth/password-links";
import { isActiveStaffUser, type StaffStatus } from "@/server/auth/staff-members";
import type { Db } from "@/server/auth/types";
import type { Mail, Mailer } from "@/server/mail";

/** Better Auth real sobre la base de la prueba, sin cookies de Next. */
export function testAuth(db: Db, idleMinutes = 480) {
  return createAuth({
    db,
    secret: "s".repeat(32),
    baseURL: "http://localhost:3000",
    idleMinutes,
    nextCookies: false,
    canOpenSession: (userId) => isActiveStaffUser(db, userId),
  });
}

export const LINK_SETTINGS: LinkSettings = {
  appUrl: "http://localhost:3000",
  appName: "Kopro",
  invitationTtlHours: 72,
  resetTtlMinutes: 60,
};

/**
 * Hash por contraseña, calculado una vez por archivo: scrypt es caro a propósito
 * y, con muchas pruebas en paralelo, haría vencer las demás.
 */
const hashes = new Map<string, Promise<string>>();
function cachedHash(password: string): Promise<string> {
  let hash = hashes.get(password);
  if (!hash) {
    hash = hashPassword(password);
    hashes.set(password, hash);
  }
  return hash;
}

/** Usuario de la administración en la base; con `password`, ya creó su contraseña. */
export async function seedStaffUser(
  db: Db,
  user: {
    id?: string;
    email: string;
    name?: string;
    role: LoginRole;
    /** Un proyecto (o null para el superadmin); `projectIds` para varios. */
    projectId?: string | null;
    projectIds?: string[];
    status?: StaffStatus;
    password?: string;
  },
): Promise<string> {
  const id = user.id ?? crypto.randomUUID();
  await db
    .insert(users)
    .values({ id, name: user.name ?? "Ana", email: user.email, emailVerified: Boolean(user.password) });
  if (user.password) {
    await db
      .insert(accounts)
      .values({ accountId: id, providerId: "credential", userId: id, password: await cachedHash(user.password) });
  }
  await db.insert(staffMembers).values({
    userId: id,
    role: user.role,
    status: user.status ?? (user.password ? "active" : "invited"),
  });
  const projectIds = user.projectIds ?? (user.projectId ? [user.projectId] : []);
  if (projectIds.length > 0) {
    await db.insert(staffProjectAccess).values(projectIds.map((projectId) => ({ userId: id, projectId })));
  }
  return id;
}

/** Cartero de prueba: guarda los correos en memoria. */
export function memoryMailer(): Mailer & { sent: Mail[] } {
  const sent: Mail[] = [];
  return {
    sent,
    async send(mail) {
      sent.push(mail);
    },
  };
}

export const failingMailer: Mailer = {
  async send() {
    throw new Error("el proveedor de correo falló");
  },
};

/** Token del enlace de un correo de invitación o de restablecimiento. */
export function tokenFromMail(mail: Mail | undefined): string {
  const match = /\/restablecer\/confirmar\?token=([A-Za-z0-9_-]{43})/.exec(mail?.text ?? "");
  if (!match?.[1]) throw new Error("El correo no trae un enlace válido.");
  return match[1];
}

/** Cookie de sesión de una respuesta de Better Auth, lista para mandarla en `Cookie`. */
export function sessionCookie(headers: Headers): string {
  return headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}
