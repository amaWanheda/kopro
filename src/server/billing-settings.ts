import "server-only";

import { and, asc, desc, eq, isNull, max } from "drizzle-orm";
import Decimal from "decimal.js";

import { WRITE_ROLES } from "@/config/roles";
import { feeDayCorrections, ibcRates, lotCreditRateUsages, projects, rateCorrections, rateUsages, type IBC_SOURCES } from "@/db/schema";
import { todayInBogota } from "@/lib/dates";
import { lateRateFromIbc } from "@/lib/late-rate";
import {
  type BillingSettingsInput,
  type FeeDaysCorrectionInput,
  type IbcCorrectionInput,
  type IbcRateInput,
} from "@/lib/validation/billing";

import { recordAudit } from "./audit";
import type { ProjectSession, StaffSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { UserError } from "./errors";
import { inTransaction } from "./transaction";
import { assertRole } from "./session";

export type BillingSettings = {
  feeDueDay: number;
  feeGraceDay: number;
  minPartialPayment: number | null;
  /** Minutos del `expiration-time` del checkout de Wompi. */
  checkoutTtlMinutes: number;
  /** Minutos que debe tener un intento vigente para reutilizarse. */
  checkoutReuseMarginMinutes: number;
  /** Último día que liquidó un pago aplicado con estos días de vencimiento y gracia; null si no. */
  feeDaysUsedUntil: string | null;
  /** Correcciones de los días, de la más antigua a la más nueva. */
  feeDayCorrections: FeeDayCorrectionRow[];
  /**
   * Tasa de mora que rige hoy: 1,5 × IBC vigente, redondeada a dos decimales.
   * null si falta el IBC del mes (entonces no se liquida mora de este mes).
   */
  currentLateRate: { ibcPct: string; ratePct: string } | null;
};

export type FeeDayCorrectionRow = { effectiveFrom: string; dueDay: number; graceDay: number; reason: string };

export type CorrectionRow = { effectiveFrom: string; ratePct: string; reason: string };

const latest = (a: string | null | undefined, b: string | null | undefined) =>
  a && b ? (a > b ? a : b) : (a ?? b ?? null);

/**
 * Último día liquidado con ese parámetro por un pago aplicado o por una
 * aplicación de saldo a favor, o null si nadie lo ha usado.
 */
async function usedUntil(
  db: Db,
  where: { kind: "ibc"; month: string } | { kind: "fee_days"; projectId: string },
) {
  const [[payment], [credit]] = await Promise.all([
    db
      .select({ until: max(rateUsages.usedUntil) })
      .from(rateUsages)
      .where(
        where.kind === "ibc"
          ? and(eq(rateUsages.kind, "ibc"), eq(rateUsages.month, where.month))
          : and(eq(rateUsages.kind, where.kind), eq(rateUsages.projectId, where.projectId)),
      ),
    db
      .select({ until: max(lotCreditRateUsages.usedUntil) })
      .from(lotCreditRateUsages)
      .where(
        where.kind === "ibc"
          ? and(eq(lotCreditRateUsages.kind, "ibc"), eq(lotCreditRateUsages.month, where.month))
          : and(eq(lotCreditRateUsages.kind, where.kind), eq(lotCreditRateUsages.projectId, where.projectId)),
      ),
  ]);
  return latest(payment?.until, credit?.until);
}

async function listFeeDayCorrections(db: Db, projectId: string): Promise<FeeDayCorrectionRow[]> {
  return db
    .select({
      effectiveFrom: feeDayCorrections.effectiveFrom,
      dueDay: feeDayCorrections.dueDay,
      graceDay: feeDayCorrections.graceDay,
      reason: feeDayCorrections.reason,
    })
    .from(feeDayCorrections)
    .where(eq(feeDayCorrections.projectId, projectId))
    .orderBy(asc(feeDayCorrections.effectiveFrom), asc(feeDayCorrections.recordedAt));
}

/** Día siguiente (`2026-12-31` → `2027-01-01`). */
function nextDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Valor vigente el día `day`: la corrección más reciente con vigencia ≤ day, o el valor base. */
function valueAt(base: string | null, corrections: readonly CorrectionRow[], day: string): string | null {
  let value = base;
  for (const c of corrections) if (c.effectiveFrom <= day) value = c.ratePct;
  return value;
}

/** Quita ceros sobrantes de un numeric de la base: `25.0000` → `25`, `17.8400` → `17.84`. */
function plainPct(value: string): string {
  return new Decimal(value).toFixed();
}

/**
 * IBC vigente el día `today`: el certificado de ese mes, con la corrección más
 * reciente que ya rija. null si no está registrado. Es nacional.
 */
export async function currentIbc(db: Db, today: string): Promise<string | null> {
  const month = `${today.slice(0, 7)}-01`;
  const [[row], corrections] = await Promise.all([
    db.select({ ratePct: ibcRates.ratePct }).from(ibcRates).where(eq(ibcRates.month, month)),
    listCorrections(db, { month }),
  ]);
  return valueAt(row ? plainPct(row.ratePct) : null, corrections, today);
}

export async function getBillingSettings(
  db: Db,
  session: ProjectSession,
  today: string = todayInBogota(),
): Promise<BillingSettings> {
  const [row] = await db
    .select({
      feeDueDay: projects.feeDueDay,
      feeGraceDay: projects.feeGraceDay,
      minPartialPayment: projects.minPartialPayment,
      checkoutTtlMinutes: projects.checkoutTtlMinutes,
      checkoutReuseMarginMinutes: projects.checkoutReuseMarginMinutes,
    })
    .from(projects)
    .where(eq(projects.id, session.projectId));
  if (!row) throw new UserError("El proyecto no existe.");
  const [feeDaysUsedUntil, dayCorrections, ibc] = await Promise.all([
    usedUntil(db, { kind: "fee_days", projectId: session.projectId }),
    listFeeDayCorrections(db, session.projectId),
    currentIbc(db, today),
  ]);
  return {
    ...row,
    currentLateRate: ibc === null ? null : { ibcPct: ibc, ratePct: lateRateFromIbc(ibc) },
    feeDaysUsedUntil,
    feeDayCorrections: dayCorrections,
  };
}

async function listCorrections(db: Db, where: { month?: string }): Promise<(CorrectionRow & { month: string | null })[]> {
  const rows = await db
    .select({
      month: rateCorrections.month,
      effectiveFrom: rateCorrections.effectiveFrom,
      ratePct: rateCorrections.ratePct,
      reason: rateCorrections.reason,
    })
    .from(rateCorrections)
    .where(
      and(
        eq(rateCorrections.kind, "ibc"),
        isNull(rateCorrections.projectId),
        where.month ? eq(rateCorrections.month, where.month) : undefined,
      ),
    )
    .orderBy(asc(rateCorrections.effectiveFrom), asc(rateCorrections.recordedAt));
  return rows.map((r) => ({ ...r, ratePct: plainPct(r.ratePct) }));
}

/** Días de vencimiento y gracia, abono mínimo y checkout del proyecto de la sesión. */
export async function updateBillingSettings(db: Db, session: ProjectSession, input: BillingSettingsInput): Promise<void> {
  assertRole(session, WRITE_ROLES);
  await inTransaction(db, async (tx) => {
    const [row] = await tx
      .select({
        feeDueDay: projects.feeDueDay,
        feeGraceDay: projects.feeGraceDay,
        minPartialPayment: projects.minPartialPayment,
        checkoutTtlMinutes: projects.checkoutTtlMinutes,
        checkoutReuseMarginMinutes: projects.checkoutReuseMarginMinutes,
      })
      .from(projects)
      .where(eq(projects.id, session.projectId))
      .for("update");
    if (!row) throw new UserError("El proyecto no existe.");
    const before = row;
    const unchanged = (Object.keys(input) as (keyof BillingSettingsInput)[]).every((k) => before[k] === input[k]);
    if (unchanged) return;
    if (
      (before.feeDueDay !== input.feeDueDay || before.feeGraceDay !== input.feeGraceDay) &&
      (await usedUntil(tx, { kind: "fee_days", projectId: session.projectId })) !== null
    ) {
      throw new UserError(
        "Los días de vencimiento y de gracia ya se usaron en pagos aplicados: no se pueden editar. Registra una corrección.",
        "feeDueDay",
      );
    }
    await tx.update(projects).set(input).where(eq(projects.id, session.projectId));
    await recordAudit(tx, session, {
      projectId: session.projectId,
      action: "project.billing_updated",
      entityType: "project",
      entityId: session.projectId,
      before,
      after: input,
    });
  });
}

export type IbcMonth = {
  /** `2026-12-01` */
  month: string;
  /** % EA, o null si falta registrarlo. */
  ratePct: string | null;
  /** Tasa de mora del mes: 1,5 × IBC, a dos decimales. */
  lateRatePct: string | null;
  /** Origen del IBC registrado (null si falta). */
  source: (typeof IBC_SOURCES)[number] | null;
  /** Resolución de la Superfinanciera (solo en los automáticos). */
  resolution: string | null;
  /** Cuándo se obtuvo de datos.gov.co (solo en los automáticos). */
  fetchedAt: Date | null;
  /** Último día que liquidó un pago aplicado con este IBC; null si no está en uso. */
  usedUntil: string | null;
  /** Correcciones hacia adelante del mes. */
  corrections: CorrectionRow[];
};

/** Mes siguiente al de `day` (`2026-12-18` → `2027-01-01`). */
function nextMonth(day: string): string {
  const [y, m] = day.split("-").map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
}

/**
 * IBC de los últimos meses (del siguiente hacia atrás), marcando los que faltan,
 * más los meses anteriores ya registrados. Lo ve todo el panel.
 */
export async function listIbcMonths(db: Db, today: string = todayInBogota(), recent = 12): Promise<IbcMonth[]> {
  const [rows, usages, creditUsages, corrections] = await Promise.all([
    db
      .select({
        month: ibcRates.month,
        ratePct: ibcRates.ratePct,
        source: ibcRates.source,
        resolution: ibcRates.resolution,
        fetchedAt: ibcRates.fetchedAt,
      })
      .from(ibcRates)
      .orderBy(desc(ibcRates.month)),
    db
      .select({ month: rateUsages.month, until: max(rateUsages.usedUntil) })
      .from(rateUsages)
      .where(eq(rateUsages.kind, "ibc"))
      .groupBy(rateUsages.month),
    db
      .select({ month: lotCreditRateUsages.month, until: max(lotCreditRateUsages.usedUntil) })
      .from(lotCreditRateUsages)
      .where(eq(lotCreditRateUsages.kind, "ibc"))
      .groupBy(lotCreditRateUsages.month),
    listCorrections(db, {}),
  ]);
  const known = new Map(rows.map((r) => [r.month, r]));
  const used = new Map<string, string | null>(usages.map((u) => [u.month, u.until]));
  for (const u of creditUsages) used.set(u.month, latest(used.get(u.month), u.until));
  const months = new Set<string>();
  let cursor = nextMonth(today);
  for (let i = 0; i <= recent; i++) {
    months.add(cursor);
    const [y, m] = cursor.split("-").map(Number) as [number, number];
    cursor = m === 1 ? `${y - 1}-12-01` : `${y}-${String(m - 1).padStart(2, "0")}-01`;
  }
  for (const r of rows) months.add(r.month);
  return [...months]
    .sort((a, b) => b.localeCompare(a))
    .map((month) => {
      const row = known.get(month);
      return {
        month,
        ratePct: row === undefined ? null : plainPct(row.ratePct),
        lateRatePct: row === undefined ? null : lateRateFromIbc(row.ratePct),
        source: row?.source ?? null,
        resolution: row?.resolution ?? null,
        fetchedAt: row?.fetchedAt ?? null,
        usedUntil: used.get(month) ?? null,
        corrections: corrections
          .filter((c) => c.month === month)
          .map(({ effectiveFrom, ratePct, reason }) => ({ effectiveFrom, ratePct, reason })),
      };
    })
    // El mes siguiente solo se muestra si ya está registrado (la Superfinanciera lo certifica a fin de mes).
    .filter((m) => m.month !== nextMonth(today) || m.ratePct !== null);
}

/**
 * Registra a mano (o corrige) el IBC certificado de un mes: respaldo de la
 * sincronización automática. Es nacional: afecta a todos los proyectos, por eso
 * va en la bitácora sin proyecto. Si un pago aplicado ya lo usó, no se edita:
 * se registra una corrección hacia adelante. Al corregirlo queda como manual.
 */
export async function recordIbcRate(
  db: Db,
  session: StaffSession,
  input: IbcRateInput,
  today: string = todayInBogota(),
): Promise<void> {
  assertRole(session, WRITE_ROLES);
  if (input.month > nextMonth(today)) {
    throw new UserError("Solo se registra el IBC hasta el mes siguiente.", "month");
  }
  await inTransaction(db, async (tx) => {
    const [current] = await tx
      .select({ ratePct: ibcRates.ratePct, source: ibcRates.source })
      .from(ibcRates)
      .where(eq(ibcRates.month, input.month))
      .for("update");
    const before = current ? { ratePct: plainPct(current.ratePct), source: current.source } : undefined;
    if (before?.ratePct === input.ratePct) return;
    if (current && (await usedUntil(tx, { kind: "ibc", month: input.month })) !== null) {
      throw new UserError(
        "Este IBC ya se usó en pagos aplicados: no se puede editar. Registra una corrección con fecha de vigencia.",
        "ratePct",
      );
    }
    // El mes ya está bloqueado (o su hueco, si no existe): se actualiza o se crea. Si otro lo
    // crea a la vez, uno de los dos choca (interbloqueo) y se repite la transacción.
    if (current) {
      await tx
        .update(ibcRates)
        .set({
          ratePct: input.ratePct,
          source: "manual",
          resolution: null,
          validFrom: null,
          validTo: null,
          fetchedAt: null,
          recordedBy: session.authUserId,
          recordedAt: new Date(),
        })
        .where(eq(ibcRates.month, input.month));
    } else {
      await tx
        .insert(ibcRates)
        .values({ month: input.month, ratePct: input.ratePct, source: "manual", recordedBy: session.authUserId });
    }
    await recordAudit(tx, session, {
      projectId: null,
      action: current ? "ibc_rate.corrected" : "ibc_rate.recorded",
      entityType: "ibc_rate",
      entityId: input.month,
      ...(before ? { before } : {}),
      after: { ratePct: input.ratePct, source: "manual", lateRatePct: lateRateFromIbc(input.ratePct) },
    });
  });
}

/**
 * Primer día en que puede regir una corrección: desde hoy y después del último
 * día ya liquidado por un pago aplicado. Así nunca cambia lo ya cobrado.
 */
export function earliestCorrectionDay(today: string, lastUsed: string | null): string {
  if (lastUsed === null) return today;
  const after = nextDay(lastUsed);
  return after > today ? after : today;
}

/**
 * Corrección del IBC de un mes, que rige desde `effectiveFrom` hasta fin de
 * mes (o la siguiente corrección), solo hacia adelante. El IBC original no se
 * toca. Bitácora con el valor que regía antes y el nuevo.
 */
export async function recordIbcCorrection(
  db: Db,
  session: StaffSession,
  input: IbcCorrectionInput,
  today: string = todayInBogota(),
): Promise<void> {
  assertRole(session, WRITE_ROLES);
  if (input.effectiveFrom.slice(0, 7) !== input.month.slice(0, 7)) {
    throw new UserError("La vigencia debe caer dentro del mes que corriges.", "effectiveFrom");
  }
  await inTransaction(db, async (tx) => {
    // Bloquea el IBC del mes: un pago que lo esté usando termina antes (o espera).
    const [current] = await tx
      .select({ ratePct: ibcRates.ratePct })
      .from(ibcRates)
      .where(eq(ibcRates.month, input.month))
      .for("update");
    if (!current) throw new UserError("Ese mes no tiene IBC registrado: regístralo primero.", "month");
    const earliest = earliestCorrectionDay(today, await usedUntil(tx, { kind: "ibc", month: input.month }));
    if (earliest.slice(0, 7) > input.month.slice(0, 7)) {
      throw new UserError("Ese mes ya se liquidó en pagos aplicados: no admite correcciones.", "effectiveFrom");
    }
    if (input.effectiveFrom < earliest) {
      throw new UserError(`La corrección solo puede regir desde el ${earliest}: no cambia lo ya liquidado.`, "effectiveFrom");
    }
    const corrections = await listCorrections(tx, { month: input.month });
    const previous = valueAt(plainPct(current.ratePct), corrections, input.effectiveFrom);
    if (previous === input.ratePct) throw new UserError("Ese ya es el IBC vigente en esa fecha.", "ratePct");
    // Id generado aquí: MariaDB no tiene `returning` en Drizzle.
    const row = { id: crypto.randomUUID() };
    await tx.insert(rateCorrections).values({
      id: row.id,
      kind: "ibc",
      month: input.month,
      ratePct: input.ratePct,
      effectiveFrom: input.effectiveFrom,
      reason: input.reason,
      recordedBy: session.authUserId,
    });
    await recordAudit(tx, session, {
      projectId: null,
      action: "ibc_rate.correction_recorded",
      entityType: "ibc_rate",
      entityId: input.month,
      before: { ratePct: previous, effectiveFrom: input.effectiveFrom },
      after: { ratePct: input.ratePct, effectiveFrom: input.effectiveFrom, reason: input.reason, correctionId: row.id },
    });
  });
}

/** Primer día del mes siguiente al de `day`. */
function firstOfNextMonth(day: string): string {
  const [y, m] = day.split("-").map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
}

/**
 * Primer periodo desde el que puede regir una corrección de días: un primer
 * día de mes, desde hoy y posterior al último día ya liquidado.
 */
export function earliestFeeDaysPeriod(today: string, lastUsed: string | null): string {
  const earliest = earliestCorrectionDay(today, lastUsed);
  return earliest.endsWith("-01") ? earliest : firstOfNextMonth(earliest);
}

/**
 * Corrección de los días de vencimiento y de gracia del proyecto de la sesión:
 * rige para las cuotas desde el periodo `effectiveFrom`, solo hacia adelante.
 * Los días del proyecto no se tocan. Bitácora con los días anteriores y los nuevos.
 */
export async function recordFeeDaysCorrection(
  db: Db,
  session: ProjectSession,
  input: FeeDaysCorrectionInput,
  today: string = todayInBogota(),
): Promise<void> {
  assertRole(session, WRITE_ROLES);
  await inTransaction(db, async (tx) => {
    const [project] = await tx
      .select({ dueDay: projects.feeDueDay, graceDay: projects.feeGraceDay })
      .from(projects)
      .where(eq(projects.id, session.projectId))
      .for("update");
    if (!project) throw new UserError("El proyecto no existe.");
    const earliest = earliestFeeDaysPeriod(today, await usedUntil(tx, { kind: "fee_days", projectId: session.projectId }));
    if (input.effectiveFrom < earliest) {
      throw new UserError(
        `La corrección solo puede regir desde las cuotas de ${earliest.slice(0, 7)}: no cambia lo ya liquidado.`,
        "effectiveFrom",
      );
    }
    let previous = { dueDay: project.dueDay, graceDay: project.graceDay };
    for (const c of await listFeeDayCorrections(tx, session.projectId)) {
      if (c.effectiveFrom <= input.effectiveFrom) previous = { dueDay: c.dueDay, graceDay: c.graceDay };
    }
    if (previous.dueDay === input.dueDay && previous.graceDay === input.graceDay) {
      throw new UserError("Esos ya son los días vigentes para ese periodo.", "dueDay");
    }
    // Id generado aquí: MariaDB no tiene `returning` en Drizzle.
    const row = { id: crypto.randomUUID() };
    await tx
      .insert(feeDayCorrections)
      .values({ id: row.id, projectId: session.projectId, ...input, recordedBy: session.authUserId });
    await recordAudit(tx, session, {
      projectId: session.projectId,
      action: "project.fee_days_correction_recorded",
      entityType: "project",
      entityId: session.projectId,
      before: { feeDueDay: previous.dueDay, feeGraceDay: previous.graceDay, effectiveFrom: input.effectiveFrom },
      after: {
        feeDueDay: input.dueDay,
        feeGraceDay: input.graceDay,
        effectiveFrom: input.effectiveFrom,
        reason: input.reason,
        correctionId: row.id,
      },
    });
  });
}
