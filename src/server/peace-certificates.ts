import "server-only";

import { and, count, desc, eq, gte, isNull, max, sql } from "drizzle-orm";

import type { FeeKind } from "@/config/fees";
import { PAGE_SIZE } from "@/config/lots";
import { EXPORT_ROLES, STAFF_ROLES, WRITE_ROLES } from "@/config/roles";
import { certificateSigners, ibcRates, lotResidents, lots, peaceCertificates, projects, residents } from "@/db/schema";
import type { CertificateSignerInput } from "@/lib/validation/peace-certificates";

import { type AuditActor, recordAudit } from "./audit";
import type { ResidentSession } from "./auth/resident-session";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { UserError } from "./errors";
import type { FeeBalance } from "./payments/balance";
import { feeDates, type LateInterestTerms } from "./payments/late-interest";
import {
  alertMissingParameter,
  BALANCE_UNAVAILABLE,
  BalanceUnavailableError,
  computeLotBalance,
  loadInterestTerms,
} from "./payments/lot-fees";
import { assertRole } from "./session";
import { validateSignaturePng } from "./signature-png";
import { inTransaction } from "./transaction";

/**
 * Paz y salvo de un lote (sección «Paz y salvo»).
 *
 * - Se emite si el lote tiene residente y no debe nada hoy (Bogotá): ninguna
 *   cuota ordinaria, extraordinaria ni multa con vencimiento hoy o antes tiene
 *   capital o mora pendientes. Sale de `computeLotBalance(...).fees`; una cuota
 *   que ya se puede pagar pero aún no vence no lo impide. El saldo a favor no
 *   compensa una deuda (no rebaja nada hasta que la administración lo aplique).
 * - Vale hasta el día anterior al próximo vencimiento de la cuota ordinaria,
 *   incluido, aunque esa cuota aún no se haya generado. Emitido la víspera del
 *   vencimiento, vale solo ese día.
 * - Lo firma el firmante vigente del proyecto (nombre, cargo e imagen). Sin él no se emite.
 * - Sin cédula, teléfono ni correo, ni en el PDF ni en `audit_log`.
 */

/** Lo que ve el residente si no hay firmante o el lote ya no es suyo. */
export const PEACE_UNAVAILABLE = "El paz y salvo no está disponible en este momento. Comunícate con la administración.";

type Scope = { projectId: string; lotId: string };

/** Cuota que impide el paz y salvo: vence hoy o antes y aún debe capital o mora. */
export type PeaceBlocker = {
  feeId: string;
  period: string;
  kind: FeeKind;
  dueDate: string;
  capital: number;
  interest: number;
};

/** Cuotas que impiden emitir el paz y salvo a `today`. Función pura. */
export function peaceBlockers(fees: readonly FeeBalance[], today: string): PeaceBlocker[] {
  return fees
    .filter((f) => f.dueDate <= today && f.capital + f.interest > 0)
    .map((f) => ({ feeId: f.feeId, period: f.period, kind: f.kind, dueDate: f.dueDate, capital: f.capital, interest: f.interest }));
}

const nextMonth = (period: string) => {
  const [year, month] = period.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
};

const previousDay = (date: string) => {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);
};

/**
 * Vigencia: el día anterior al primer vencimiento de la cuota ordinaria posterior
 * a `issuedOn` (con los días del proyecto y sus correcciones), incluido. Nunca es
 * anterior a `issuedOn`: emitido la víspera, vale solo ese día. Función pura.
 */
export function certificateValidUntil(
  issuedOn: string,
  terms: Pick<LateInterestTerms, "dueDay" | "graceDay" | "feeDayCorrections">,
): string {
  let period = `${issuedOn.slice(0, 7)}-01`;
  // El vencimiento cae en el mismo mes del periodo: a lo sumo el mes siguiente.
  for (let i = 0; i < 2; i++) {
    const { dueDate } = feeDates(period, terms);
    if (dueDate > issuedOn) return previousDay(dueDate);
    period = nextMonth(period);
  }
  throw new Error(`No se encontró el próximo vencimiento después de ${issuedOn}.`);
}

export type SignerSummary = { id: string; name: string; title: string; createdAt: Date };

/** Cómo está el lote hoy frente al paz y salvo. */
export type PeaceCheck = {
  lot: { id: string; blockNumber: string; lotNumber: string };
  resident: { id: string; name: string } | null;
  debt: { ok: true; blockers: PeaceBlocker[] } | { ok: false; missingParameter: string };
  signer: SignerSummary | null;
  validUntil: string;
};

export function canIssue(check: PeaceCheck): boolean {
  return check.resident !== null && check.debt.ok && check.debt.blockers.length === 0 && check.signer !== null;
}

async function currentSigner(db: Db, projectId: string): Promise<SignerSummary | null> {
  const [signer] = await db
    .select({ id: certificateSigners.id, name: certificateSigners.name, title: certificateSigners.title, createdAt: certificateSigners.createdAt })
    .from(certificateSigners)
    .where(eq(certificateSigners.projectId, projectId))
    .orderBy(desc(certificateSigners.createdAt), desc(certificateSigners.id))
    .limit(1);
  return signer ?? null;
}

/**
 * Estado del lote a `today`. Null si el lote no es del proyecto. Sin control de
 * acceso: quien la llame ya verificó la sesión.
 */
async function checkLot(db: Db, scope: Scope, today: string): Promise<PeaceCheck | null> {
  const [lot] = await db
    .select({ id: lots.id, blockNumber: lots.blockNumber, lotNumber: lots.lotNumber })
    .from(lots)
    .where(and(eq(lots.projectId, scope.projectId), eq(lots.id, scope.lotId)));
  if (!lot) return null;
  const [[resident], signer, terms] = await Promise.all([
    db
      .select({ id: residents.id, name: residents.fullName })
      .from(lotResidents)
      .innerJoin(residents, and(eq(residents.projectId, lotResidents.projectId), eq(residents.id, lotResidents.residentId)))
      .where(and(eq(lotResidents.projectId, scope.projectId), eq(lotResidents.lotId, scope.lotId), isNull(residents.deletedAt)))
      .limit(1),
    currentSigner(db, scope.projectId),
    loadInterestTerms(db, scope.projectId),
  ]);
  let debt: PeaceCheck["debt"];
  try {
    debt = { ok: true, blockers: peaceBlockers((await computeLotBalance(db, scope, today)).fees, today) };
  } catch (error) {
    if (!(error instanceof BalanceUnavailableError)) throw error;
    debt = { ok: false, missingParameter: error.reason };
  }
  return { lot, resident: resident ?? null, debt, signer, validUntil: certificateValidUntil(today, terms) };
}

const LOT_ID = /^[0-9a-f-]{36}$/i;

/** Panel: estado del lote frente al paz y salvo. Null si no es del proyecto de la sesión. Todos los roles del panel. */
export async function getStaffPeaceCheck(db: Db, session: ProjectSession, lotId: string, today: string): Promise<PeaceCheck | null> {
  assertRole(session, STAFF_ROLES);
  if (!LOT_ID.test(lotId)) return null;
  return checkLot(db, { projectId: session.projectId, lotId }, today);
}

export type IssuedCertificate = { id: string; number: number; validUntil: string; reused: boolean };

type IssueOutcome = { ok: true; certificate: IssuedCertificate } | { ok: false; check: PeaceCheck };

/**
 * Emite el paz y salvo del lote en una sola transacción, con los bloqueos en el
 * orden del pago (proyecto, lote e IBC) antes de leer saldos. Si ya hay uno
 * vigente del mismo lote, residente y firmante, lo devuelve sin gastar otro número.
 */
async function issue(db: Db, scope: Scope, today: string, actor: AuditActor): Promise<IssueOutcome | null> {
  return inTransaction(db, async (tx) => {
    await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, scope.projectId)).for("update");
    await tx
      .select({ id: lots.id })
      .from(lots)
      .where(and(eq(lots.projectId, scope.projectId), eq(lots.id, scope.lotId)))
      .for("update");
    // Como en el pago: una corrección del IBC no se cruza con este cálculo.
    await tx.execute(sql`select ${ibcRates.month} from ${ibcRates} lock in share mode`);

    const check = await checkLot(tx, scope, today);
    if (!check) return null;
    const { resident, signer } = check;
    if (!canIssue(check) || !resident || !signer) return { ok: false, check };
    if ("residentId" in actor && actor.residentId !== resident.id) return { ok: false, check: { ...check, resident: null } };

    const [existing] = await tx
      .select({ id: peaceCertificates.id, number: peaceCertificates.number, validUntil: peaceCertificates.validUntil })
      .from(peaceCertificates)
      .where(
        and(
          eq(peaceCertificates.projectId, scope.projectId),
          eq(peaceCertificates.lotId, scope.lotId),
          eq(peaceCertificates.residentId, resident.id),
          eq(peaceCertificates.signerId, signer.id),
          gte(peaceCertificates.validUntil, today),
        ),
      )
      .orderBy(desc(peaceCertificates.number))
      .limit(1);
    if (existing) return { ok: true, certificate: { ...existing, reused: true } };

    // El proyecto está bloqueado: el consecutivo no tiene huecos ni se repite.
    const [last] = await tx
      .select({ number: max(peaceCertificates.number) })
      .from(peaceCertificates)
      .where(eq(peaceCertificates.projectId, scope.projectId));
    const certificate = { id: crypto.randomUUID(), number: (last?.number ?? 0) + 1, validUntil: check.validUntil };
    await tx.insert(peaceCertificates).values({
      ...certificate,
      ...scope,
      residentId: resident.id,
      signerId: signer.id,
      issuedOn: today,
      residentName: resident.name,
      blockNumber: check.lot.blockNumber,
      lotNumber: check.lot.lotNumber,
      ...("authUserId" in actor ? { issuedByUserId: actor.authUserId } : { issuedByResidentId: actor.residentId }),
    });
    // Sin nombres: solo identificadores, número y fechas.
    await recordAudit(tx, actor, {
      projectId: scope.projectId,
      action: "peace_certificate.issued",
      entityType: "peace_certificate",
      entityId: certificate.id,
      after: {
        lotId: scope.lotId,
        residentId: resident.id,
        signerId: signer.id,
        number: certificate.number,
        issuedOn: today,
        validUntil: certificate.validUntil,
      },
    });
    return { ok: true, certificate: { ...certificate, reused: false } };
  });
}

/** Por qué el panel no puede emitir, en palabras de la administración. */
function staffReason(check: PeaceCheck): string {
  if (!check.resident) return "El lote no tiene residente.";
  if (!check.debt.ok) return `No se puede calcular el saldo del lote: ${check.debt.missingParameter}`;
  if (check.debt.blockers.length > 0) return "El lote tiene cuotas vencidas con saldo pendiente.";
  return "Configura el firmante (nombre, cargo e imagen de la firma) antes de emitir.";
}

/** Panel: emite (o devuelve el vigente) el paz y salvo de un lote del proyecto de la sesión. */
export async function issueStaffCertificate(db: Db, session: ProjectSession, lotId: string, today: string): Promise<IssuedCertificate> {
  assertRole(session, WRITE_ROLES);
  if (!LOT_ID.test(lotId)) throw new UserError("El lote no existe.");
  const outcome = await issue(db, { projectId: session.projectId, lotId }, today, { authUserId: session.authUserId });
  if (!outcome) throw new UserError("El lote no existe.");
  if (!outcome.ok) throw new UserError(staffReason(outcome.check));
  return outcome.certificate;
}

export type ResidentPeaceStatus =
  | { kind: "eligible"; validUntil: string }
  | { kind: "debt"; blockers: PeaceBlocker[] }
  | { kind: "unavailable"; message: string };

/** El residente de la sesión ya no es el del lote, o falta el firmante: mensaje genérico. */
async function residentStatus(db: Db, session: ResidentSession, check: PeaceCheck): Promise<ResidentPeaceStatus> {
  if (!check.debt.ok) {
    await alertMissingParameter(db, { projectId: session.projectId, lotId: session.lotId }, check.debt.missingParameter);
    return { kind: "unavailable", message: BALANCE_UNAVAILABLE };
  }
  if (check.resident?.id !== session.residentId || !check.signer) return { kind: "unavailable", message: PEACE_UNAVAILABLE };
  if (check.debt.blockers.length > 0) return { kind: "debt", blockers: check.debt.blockers };
  return { kind: "eligible", validUntil: check.validUntil };
}

/** Portal: si el lote de la sesión puede descargar su paz y salvo hoy. Proyecto, lote y residente salen de la sesión. */
export async function getResidentPeaceStatus(db: Db, session: ResidentSession, today: string): Promise<ResidentPeaceStatus> {
  assertRole(session, ["residente"]);
  const check = await checkLot(db, { projectId: session.projectId, lotId: session.lotId }, today);
  if (!check) throw new Error("El lote de la sesión no existe.");
  return residentStatus(db, session, check);
}

export type ResidentIssueResult = { ok: true; certificate: IssuedCertificate } | { ok: false; status: ResidentPeaceStatus };

/** Portal: emite (o devuelve el vigente) el paz y salvo del lote y el residente de la sesión. */
export async function issueResidentCertificate(db: Db, session: ResidentSession, today: string): Promise<ResidentIssueResult> {
  assertRole(session, ["residente"]);
  const outcome = await issue(db, { projectId: session.projectId, lotId: session.lotId }, today, {
    role: "residente",
    residentId: session.residentId,
  });
  if (!outcome) throw new Error("El lote de la sesión no existe.");
  if (outcome.ok) return outcome;
  // El aviso de parámetro faltante va fuera de la transacción de la emisión.
  return { ok: false, status: await residentStatus(db, session, outcome.check) };
}

export type CertificateListItem = {
  id: string;
  number: number;
  blockNumber: string;
  lotNumber: string;
  residentName: string;
  issuedOn: string;
  validUntil: string;
  status: "valid" | "expired";
};

/** Panel: certificados del proyecto, del más reciente al más antiguo. Todos los roles del panel. */
export async function listCertificates(
  db: Db,
  session: ProjectSession,
  requestedPage: number,
  today: string,
): Promise<{ rows: CertificateListItem[]; total: number; page: number; pages: number }> {
  assertRole(session, STAFF_ROLES);
  const where = eq(peaceCertificates.projectId, session.projectId);
  const [totals] = await db.select({ total: count() }).from(peaceCertificates).where(where);
  const total = totals?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(requestedPage, pages);
  const rows = await db
    .select({
      id: peaceCertificates.id,
      number: peaceCertificates.number,
      blockNumber: peaceCertificates.blockNumber,
      lotNumber: peaceCertificates.lotNumber,
      residentName: peaceCertificates.residentName,
      issuedOn: peaceCertificates.issuedOn,
      validUntil: peaceCertificates.validUntil,
    })
    .from(peaceCertificates)
    .where(where)
    .orderBy(desc(peaceCertificates.number))
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);
  return {
    rows: rows.map((r) => ({ ...r, status: r.validUntil >= today ? "valid" : "expired" })),
    total,
    page,
    pages,
  };
}

/** Firmante vigente para la vista previa del panel, con la imagen (solo para quien la cambia). */
export type SignerPreview = SignerSummary & { imageDataUrl: string | null };

export async function getSignerPreview(db: Db, session: ProjectSession): Promise<SignerPreview | null> {
  assertRole(session, STAFF_ROLES);
  const signer = await currentSigner(db, session.projectId);
  if (!signer) return null;
  if (!(WRITE_ROLES as readonly string[]).includes(session.role)) return { ...signer, imageDataUrl: null };
  const [row] = await db
    .select({ png: certificateSigners.signaturePng })
    .from(certificateSigners)
    .where(and(eq(certificateSigners.projectId, session.projectId), eq(certificateSigners.id, signer.id)));
  return { ...signer, imageDataUrl: row ? `data:image/png;base64,${Buffer.from(row.png).toString("base64")}` : null };
}

/** Panel: registra el firmante nuevo del proyecto (una fila nueva; la anterior queda para los ya emitidos). */
export async function saveCertificateSigner(
  db: Db,
  session: ProjectSession,
  input: CertificateSignerInput,
  signature: Buffer,
): Promise<{ id: string }> {
  assertRole(session, WRITE_ROLES);
  validateSignaturePng(signature);
  return inTransaction(db, async (tx) => {
    await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, session.projectId)).for("update");
    const previous = await currentSigner(tx, session.projectId);
    const signer = { id: crypto.randomUUID() };
    await tx.insert(certificateSigners).values({
      ...signer,
      projectId: session.projectId,
      name: input.name,
      title: input.title,
      signaturePng: signature,
      createdBy: session.authUserId,
    });
    // Sin el nombre, el cargo ni la imagen.
    await recordAudit(tx, { authUserId: session.authUserId }, {
      projectId: session.projectId,
      action: "certificate_signer.changed",
      entityType: "certificate_signer",
      entityId: signer.id,
      after: { previousSignerId: previous?.id ?? null, imageBytes: signature.length },
    });
    return signer;
  });
}

/** Lo que necesita el PDF. */
export type CertificateDocument = {
  id: string;
  number: number;
  projectName: string;
  residentName: string;
  blockNumber: string;
  lotNumber: string;
  issuedOn: string;
  validUntil: string;
  signer: { name: string; title: string; png: Buffer };
};

/** La descarga no procede: no existe (404) o ya no es válida (409). */
export class CertificateUnavailableError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409,
  ) {
    super(message);
    this.name = "CertificateUnavailableError";
  }
}

const CERTIFICATE_ID = /^[0-9a-f-]{36}$/i;

/**
 * El certificado del proyecto, solo si sigue vigente, el residente sigue en el
 * lote y el lote no debe nada hoy. `missingParameter`: falta un parámetro de mora.
 */
async function loadDownloadable(
  db: Db,
  projectId: string,
  certificateId: string,
  today: string,
): Promise<{ ok: true; document: CertificateDocument; lotId: string; residentId: string } | { ok: false; error: CertificateUnavailableError; missingParameter?: string; lotId?: string; residentId?: string }> {
  const notFound = { ok: false as const, error: new CertificateUnavailableError("El certificado no existe.", 404) };
  if (!CERTIFICATE_ID.test(certificateId)) return notFound;
  const [row] = await db
    .select({
      id: peaceCertificates.id,
      number: peaceCertificates.number,
      lotId: peaceCertificates.lotId,
      residentId: peaceCertificates.residentId,
      residentName: peaceCertificates.residentName,
      blockNumber: peaceCertificates.blockNumber,
      lotNumber: peaceCertificates.lotNumber,
      issuedOn: peaceCertificates.issuedOn,
      validUntil: peaceCertificates.validUntil,
      projectName: projects.name,
      signerName: certificateSigners.name,
      signerTitle: certificateSigners.title,
      signerPng: certificateSigners.signaturePng,
    })
    .from(peaceCertificates)
    .innerJoin(projects, eq(projects.id, peaceCertificates.projectId))
    .innerJoin(
      certificateSigners,
      and(eq(certificateSigners.projectId, peaceCertificates.projectId), eq(certificateSigners.id, peaceCertificates.signerId)),
    )
    .where(and(eq(peaceCertificates.projectId, projectId), eq(peaceCertificates.id, certificateId)));
  if (!row) return notFound;
  const invalid = (message: string) => ({ ok: false as const, lotId: row.lotId, residentId: row.residentId, error: new CertificateUnavailableError(message, 409) });
  if (row.validUntil < today) return invalid("El certificado ya venció. Emite uno nuevo.");
  const check = await checkLot(db, { projectId, lotId: row.lotId }, today);
  if (!check) return notFound;
  if (check.resident?.id !== row.residentId) return invalid("El residente del certificado ya no es el del lote. Emite uno nuevo.");
  if (!check.debt.ok) {
    return { ...invalid(`No se puede calcular el saldo del lote: ${check.debt.missingParameter}`), missingParameter: check.debt.missingParameter };
  }
  if (check.debt.blockers.length > 0) return invalid("El lote tiene cuotas vencidas con saldo pendiente: el certificado ya no es válido.");
  return {
    ok: true,
    lotId: row.lotId,
    residentId: row.residentId,
    document: {
      id: row.id,
      number: row.number,
      projectName: row.projectName,
      residentName: row.residentName,
      blockNumber: row.blockNumber,
      lotNumber: row.lotNumber,
      issuedOn: row.issuedOn,
      validUntil: row.validUntil,
      signer: { name: row.signerName, title: row.signerTitle, png: Buffer.from(row.signerPng) },
    },
  };
}

async function recordDownload(db: Db, actor: AuditActor, projectId: string, document: CertificateDocument) {
  await recordAudit(db, actor, {
    projectId,
    action: "peace_certificate.downloaded",
    entityType: "peace_certificate",
    entityId: document.id,
    after: { number: document.number },
  });
}

/** Panel: certificado ya emitido para el PDF. Solo los roles que exportan; queda en `audit_log`. */
export async function staffCertificateForDownload(
  db: Db,
  session: ProjectSession,
  certificateId: string,
  today: string,
): Promise<CertificateDocument> {
  assertRole(session, EXPORT_ROLES);
  const result = await loadDownloadable(db, session.projectId, certificateId, today);
  if (!result.ok) throw result.error;
  await recordDownload(db, { authUserId: session.authUserId }, session.projectId, result.document);
  return result.document;
}

/** Portal: certificado del lote y el residente de la sesión para el PDF; queda en `audit_log`. */
export async function residentCertificateForDownload(
  db: Db,
  session: ResidentSession,
  certificateId: string,
  today: string,
): Promise<CertificateDocument> {
  assertRole(session, ["residente"]);
  const result = await loadDownloadable(db, session.projectId, certificateId, today);
  if (!result.ok) {
    // Uno de otro lote no se distingue de uno que no existe.
    if ((result.lotId !== undefined && result.lotId !== session.lotId) || (result.residentId !== undefined && result.residentId !== session.residentId)) {
      throw new CertificateUnavailableError("El certificado no existe.", 404);
    }
    if (result.missingParameter) {
      await alertMissingParameter(db, { projectId: session.projectId, lotId: session.lotId }, result.missingParameter);
      throw new CertificateUnavailableError(BALANCE_UNAVAILABLE, 409);
    }
    if (result.error.status === 404) throw result.error;
    throw new CertificateUnavailableError(PEACE_UNAVAILABLE, 409);
  }
  if (result.lotId !== session.lotId || result.residentId !== session.residentId) {
    throw new CertificateUnavailableError("El certificado no existe.", 404);
  }
  await recordDownload(db, { role: "residente", residentId: session.residentId }, session.projectId, result.document);
  return result.document;
}
