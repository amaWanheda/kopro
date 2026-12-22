import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { and, eq, gt, isNull } from "drizzle-orm";

import { PASSWORD_LINK_PATH } from "@/config/auth";
import { staffPasswordTokens, type STAFF_TOKEN_PURPOSES } from "@/db/schema";

import type { Mail, Mailer } from "../mail";

import type { Db } from "./types";

export type LinkPurpose = (typeof STAFF_TOKEN_PURPOSES)[number];

/** 32 bytes aleatorios en base64url: 43 caracteres. */
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

export function isTokenFormat(token: string): boolean {
  return TOKEN_FORMAT.test(token);
}

/** En la base solo va el SHA-256 del token: quien lea la tabla no puede usar los enlaces. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * Crea un enlace de un solo uso para el usuario y anula los anteriores que no
 * se hayan usado. Devuelve el token, que solo debe ir en el correo.
 */
export async function issuePasswordLink(
  db: Db,
  input: { userId: string; purpose: LinkPurpose; now: Date; ttlMs: number },
): Promise<string> {
  await revokePasswordLinks(db, input.userId, input.now);
  const token = randomBytes(32).toString("base64url");
  await db.insert(staffPasswordTokens).values({
    userId: input.userId,
    purpose: input.purpose,
    tokenHash: hashToken(token),
    expiresAt: new Date(input.now.getTime() + input.ttlMs),
    createdAt: input.now,
  });
  return token;
}

/** Anula los enlaces pendientes del usuario (se marcan como usados). */
export async function revokePasswordLinks(db: Db, userId: string, now: Date): Promise<void> {
  await db
    .update(staffPasswordTokens)
    .set({ usedAt: now })
    .where(and(eq(staffPasswordTokens.userId, userId), isNull(staffPasswordTokens.usedAt)));
}

/**
 * Enlace vigente (sin usar y sin vencer), o null. Con `forUpdate`, bloquea la
 * fila: dentro de una transacción, dos envíos del mismo enlace no pasan ambos.
 */
export async function findValidPasswordLink(
  db: Db,
  token: string,
  now: Date,
  opts: { forUpdate?: boolean } = {},
): Promise<{ id: string; userId: string; purpose: LinkPurpose } | null> {
  if (!isTokenFormat(token)) return null;
  const query = db
    .select({ id: staffPasswordTokens.id, userId: staffPasswordTokens.userId, purpose: staffPasswordTokens.purpose })
    .from(staffPasswordTokens)
    .where(
      and(
        eq(staffPasswordTokens.tokenHash, hashToken(token)),
        isNull(staffPasswordTokens.usedAt),
        gt(staffPasswordTokens.expiresAt, now),
      ),
    );
  const [row] = opts.forUpdate ? await query.for("update") : await query;
  return row ?? null;
}

export function passwordLinkUrl(appUrl: string, token: string): string {
  const url = new URL(PASSWORD_LINK_PATH, appUrl);
  url.searchParams.set("token", token);
  return url.toString();
}

/** Texto de los correos de invitación y de restablecimiento. */
export function passwordLinkMail(input: {
  to: string;
  name: string;
  purpose: LinkPurpose;
  url: string;
  validFor: string;
  appName: string;
}): Mail {
  const invitation = input.purpose === "invitation";
  return {
    to: input.to,
    subject: invitation ? `Te invitaron al panel de ${input.appName}` : "Restablece tu contraseña",
    text: [
      `Hola, ${input.name}:`,
      "",
      invitation
        ? `Te invitaron al panel de administración de ${input.appName}. Crea tu contraseña en este enlace:`
        : "Recibimos una solicitud para restablecer tu contraseña. Crea una nueva en este enlace:",
      "",
      input.url,
      "",
      `El enlace sirve una sola vez y vence en ${input.validFor}.`,
      invitation ? "" : "Si no lo pediste, ignora este correo: tu contraseña no cambia.",
    ]
      .join("\n")
      .trimEnd(),
  };
}

/** Configuración de los enlaces: origen de la app y vigencias. */
export type LinkSettings = {
  appUrl: string;
  appName: string;
  invitationTtlHours: number;
  resetTtlMinutes: number;
};

function validFor(settings: LinkSettings, purpose: LinkPurpose): { ms: number; text: string } {
  if (purpose === "invitation") {
    const h = settings.invitationTtlHours;
    return { ms: h * 3_600_000, text: h % 24 === 0 ? plural(h / 24, "día", "días") : plural(h, "hora", "horas") };
  }
  const m = settings.resetTtlMinutes;
  return { ms: m * 60_000, text: m % 60 === 0 ? plural(m / 60, "hora", "horas") : plural(m, "minuto", "minutos") };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Crea el enlace (anulando los anteriores) y envía el correo. Llámala dentro de
 * la transacción del cambio: si el envío falla, el enlace no queda creado.
 */
export async function sendPasswordLink(
  deps: { db: Db; mailer: Mailer; settings: LinkSettings; now: Date },
  user: { userId: string; email: string; name: string },
  purpose: LinkPurpose,
): Promise<void> {
  const ttl = validFor(deps.settings, purpose);
  const token = await issuePasswordLink(deps.db, { userId: user.userId, purpose, now: deps.now, ttlMs: ttl.ms });
  await deps.mailer.send(
    passwordLinkMail({
      to: user.email,
      name: user.name,
      purpose,
      url: passwordLinkUrl(deps.settings.appUrl, token),
      validFor: ttl.text,
      appName: deps.settings.appName,
    }),
  );
}
