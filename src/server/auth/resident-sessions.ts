import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { and, eq, inArray, lte, or } from "drizzle-orm";

import { DATA_CONSENT_VERSION } from "@/config/auth";
import { lotResidents, lots, projects, residentSessions, residents } from "@/db/schema";
import type { Session } from "@/server/session";

import type { Db } from "./types";

export type ResidentSession = Session & {
  role: "residente";
  projectId: string;
  /** Fila de `resident_sessions`: cerrar sesión la borra. */
  sessionId: string;
  residentId: string;
  lotId: string;
  /** `Manzana 4 · Lote 12` */
  lotLabel: string;
  /**
   * Si aceptó la versión vigente de la política de datos. Sin ella la sesión solo
   * sirve para la pantalla de autorización (ver `resident-session.ts`).
   */
  dataConsentAccepted: boolean;
};

/** Solo cuenta la autorización dada en el portal con la versión vigente de la política. */
export function hasCurrentDataConsent(version: string | null): boolean {
  return version === DATA_CONSENT_VERSION;
}

export type ResidentSessionLimits = {
  /** Vigencia máxima, aunque haya actividad. */
  maxHours: number;
  /** Plazo sin actividad tras el que vence. */
  idleMinutes: number;
};

/** La última actividad se guarda como mucho una vez por minuto (no en cada petición). */
const ACTIVITY_RESOLUTION_MS = 60_000;

/** 256 bits aleatorios en base64url: 43 caracteres. */
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

export function lotLabel(blockNumber: string, lotNumber: string): string {
  return `Manzana ${blockNumber} · Lote ${lotNumber}`;
}

/** SHA-256 en hex: lo único del token que llega a la base. */
export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * Abre una sesión para un residente ya verificado (en la transacción del
 * ingreso). Devuelve el token para la cookie; en la base queda solo su hash.
 */
export async function createResidentSession(
  db: Db,
  input: { projectId: string; residentId: string; lotId: string; now: Date; limits: ResidentSessionLimits },
): Promise<{ token: string; expiresAt: Date }> {
  const { now, limits } = input;
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + limits.maxHours * 3_600_000);
  await db.insert(residentSessions).values({
    projectId: input.projectId,
    residentId: input.residentId,
    lotId: input.lotId,
    tokenHash: hashSessionToken(token),
    createdAt: now,
    lastActivityAt: now,
    expiresAt,
  });
  return { token, expiresAt };
}

/**
 * Sesión del token, comprobada en la base en cada petición: que no haya vencido
 * (ni por tiempo ni por inactividad), que el proyecto siga activo y que el
 * residente siga activo y asociado al lote con el que ingresó. Si algo falla,
 * la borra. El proyecto sale de la sesión guardada, nunca del cliente.
 */
export async function findResidentSession(
  db: Db,
  input: { token: string; now: Date; idleMinutes: number },
): Promise<ResidentSession | null> {
  if (!TOKEN_FORMAT.test(input.token)) return null;
  const { now } = input;

  const [row] = await db
    .select({
      id: residentSessions.id,
      expiresAt: residentSessions.expiresAt,
      lastActivityAt: residentSessions.lastActivityAt,
      residentId: residents.id,
      fullName: residents.fullName,
      deletedAt: residents.deletedAt,
      dataConsentVersion: residents.dataConsentVersion,
      projectId: projects.id,
      projectName: projects.name,
      projectStatus: projects.status,
      lotId: lots.id,
      blockNumber: lots.blockNumber,
      lotNumber: lots.lotNumber,
      linkedLotId: lotResidents.lotId,
    })
    .from(residentSessions)
    .innerJoin(
      residents,
      and(eq(residents.id, residentSessions.residentId), eq(residents.projectId, residentSessions.projectId)),
    )
    .innerJoin(projects, eq(projects.id, residentSessions.projectId))
    .innerJoin(lots, and(eq(lots.id, residentSessions.lotId), eq(lots.projectId, residentSessions.projectId)))
    .leftJoin(
      lotResidents,
      and(
        eq(lotResidents.projectId, residentSessions.projectId),
        eq(lotResidents.lotId, residentSessions.lotId),
        eq(lotResidents.residentId, residentSessions.residentId),
      ),
    )
    .where(eq(residentSessions.tokenHash, hashSessionToken(input.token)));
  if (!row) return null;

  const idleCutoff = now.getTime() - input.idleMinutes * 60_000;
  const valid =
    row.expiresAt.getTime() > now.getTime() &&
    row.lastActivityAt.getTime() > idleCutoff &&
    row.projectStatus === "active" &&
    row.deletedAt === null &&
    row.linkedLotId !== null;
  if (!valid) {
    await db.delete(residentSessions).where(eq(residentSessions.id, row.id));
    return null;
  }

  if (now.getTime() - row.lastActivityAt.getTime() >= ACTIVITY_RESOLUTION_MS) {
    await db.update(residentSessions).set({ lastActivityAt: now }).where(eq(residentSessions.id, row.id));
  }

  return {
    role: "residente",
    sessionId: row.id,
    residentId: row.residentId,
    userName: row.fullName.split(" ")[0] ?? row.fullName,
    projectId: row.projectId,
    projectName: row.projectName,
    lotId: row.lotId,
    lotLabel: lotLabel(row.blockNumber, row.lotNumber),
    dataConsentAccepted: hasCurrentDataConsent(row.dataConsentVersion),
  };
}

/**
 * Borra por tandas las sesiones vencidas (por tiempo o por inactividad). Fuera de
 * la transacción del ingreso y por id: un `delete` por rango bloquearía huecos
 * del índice y chocaría con los ingresos simultáneos.
 */
export async function purgeExpiredResidentSessions(db: Db, now: Date, idleMinutes: number): Promise<void> {
  const expired = await db
    .select({ id: residentSessions.id })
    .from(residentSessions)
    .where(
      or(
        lte(residentSessions.expiresAt, now),
        lte(residentSessions.lastActivityAt, new Date(now.getTime() - idleMinutes * 60_000)),
      ),
    )
    .limit(100);
  if (expired.length === 0) return;
  await db.delete(residentSessions).where(
    inArray(
      residentSessions.id,
      expired.map((r) => r.id),
    ),
  );
}

/** Cerrar sesión: la borra en la base (la cookie sola ya no sirve). */
export async function revokeResidentSessionByToken(db: Db, token: string): Promise<void> {
  if (!TOKEN_FORMAT.test(token)) return;
  await db.delete(residentSessions).where(eq(residentSessions.tokenHash, hashSessionToken(token)));
}

/**
 * Cierra las sesiones de un residente: todas al darlo de baja, o solo las de los
 * lotes de los que se le desvincula. Llámala en la misma transacción del cambio.
 */
export async function revokeResidentSessions(
  db: Db,
  input: { projectId: string; residentId: string; lotIds?: readonly string[] },
): Promise<void> {
  if (input.lotIds?.length === 0) return;
  await db
    .delete(residentSessions)
    .where(
      and(
        eq(residentSessions.projectId, input.projectId),
        eq(residentSessions.residentId, input.residentId),
        input.lotIds ? inArray(residentSessions.lotId, [...input.lotIds]) : undefined,
      ),
    );
}
