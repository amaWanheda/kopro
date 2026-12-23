import "server-only";

import { and, asc, desc, eq, isNull, max } from "drizzle-orm";
import Decimal from "decimal.js";

import { WRITE_ROLES } from "@/config/roles";
import { feeDayCorrections, ibcRates, lotCreditRateUsages, projects, rateCorrections, rateUsages } from "@/db/schema";
import { formatPeriodDay, todayInBogota } from "@/lib/dates";
import {
  capExceededMessage,
  exceedsCap,
  legalCapPct,
  type BillingSettingsInput,
  type FeeDaysCorrectionInput,
  type IbcCorrectionInput,
  type IbcRateInput,
  type LateRateCorrectionInput,
} from "@/lib/validation/billing";

import { recordAudit } from "./audit";
import type { ProjectSession, StaffSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { UserError } from "./errors";
import { inTransaction } from "./transaction";
import { assertRole } from "./session";

export type BillingSettings = {
  /** % EA como texto exacto (`"25"`), o null si no está registrada. */
  lateInterestRatePct: string | null;
  feeDueDay: number;
  feeGraceDay: number;
  minPartialPayment: number | null;
  /** Minutos del `expiration-time` del checkout de Wompi. */
  checkoutTtlMinutes: number;
  /** Minutos que debe tener un intento vigente para reutilizarse. */
  checkoutReuseMarginMinutes: number;
  /** Último día que liquidó un pago aplicado con la tasa del proyecto; null si no está en uso. */
  lateRateUsedUntil: string | null;
  /** Correcciones de la tasa, de la más antigua a la más nueva. */
  lateRateCorrections: CorrectionRow[];
  /** Último día que liquidó un pago aplicado con estos días de vencimiento y gracia; null si no. */
  feeDaysUsedUntil: string | null;
  /** Correcciones de los días, de la más antigua a la más nueva. */
  feeDayCorrections: FeeDayCorrectionRow[];
  /**
   * Tope legal del mes vigente (1,5 × IBC). null si falta el IBC del mes.
   * `rateAboveCap`: la tasa vigente lo supera (el IBC bajó después de
   * guardarla); no se cambia, pero este mes se cobra el tope.
   */
  legalCap: { capPct: string; rateAboveCap: boolean } | null;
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
  where: { kind: "ibc"; month: string } | { kind: "late_rate" | "fee_days"; projectId: string },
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

const IN_USE_RATE =
  "La tasa de mora ya se usó en pagos aplicados: no se puede editar. Registra una corrección con fecha de vigencia.";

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
    listCorrections(db, { kind: "ibc", month }),
  ]);
  return valueAt(row ? plainPct(row.ratePct) : null, corrections, today);
}

const MISSING_IBC =
  "Registra primero el IBC certificado de este mes: sin él no se puede comprobar que la tasa no supere el tope legal (1,5 × IBC).";

export async function getBillingSettings(
  db: Db,
  session: ProjectSession,
  today: string = todayInBogota(),
): Promise<BillingSettings> {
  const [row] = await db
    .select({
      lateInterestRatePct: projects.lateInterestRatePct,
      feeDueDay: projects.feeDueDay,
      feeGraceDay: projects.feeGraceDay,
      minPartialPayment: projects.minPartialPayment,
      checkoutTtlMinutes: projects.checkoutTtlMinutes,
      checkoutReuseMarginMinutes: projects.checkoutReuseMarginMinutes,
    })
    .from(projects)
    .where(eq(projects.id, session.projectId));
  if (!row) throw new UserError("El proyecto no existe.");
  const [lateRateUsedUntil, lateRateCorrections, feeDaysUsedUntil, dayCorrections, ibc] = await Promise.all([
    usedUntil(db, { kind: "late_rate", projectId: session.projectId }),
    listCorrections(db, { kind: "late_rate", projectId: session.projectId }),
    usedUntil(db, { kind: "fee_days", projectId: session.projectId }),
    listFeeDayCorrections(db, session.projectId),
    currentIbc(db, today),
  ]);
  const baseRate = row.lateInterestRatePct === null ? null : plainPct(row.lateInterestRatePct);
  // La tasa que rige hoy: la base o su corrección más reciente ya vigente.
  const rateToday = valueAt(baseRate, lateRateCorrections, today);
  const capPct = ibc === null ? null : legalCapPct(ibc);
  return {
    ...row,
    lateInterestRatePct: baseRate,
    legalCap:
      capPct === null ? null : { capPct, rateAboveCap: rateToday !== null && exceedsCap(rateToday, capPct) },
    lateRateUsedUntil,
    lateRateCorrections: lateRateCorrections.map(({ effectiveFrom, ratePct, reason }) => ({ effectiveFrom, ratePct, reason })),
    feeDaysUsedUntil,
    feeDayCorrections: dayCorrections,
  };
}

async function listCorrections(
  db: Db,
  where: { kind: "ibc"; month?: string } | { kind: "late_rate"; projectId: string },
): Promise<(CorrectionRow & { month: string | null })[]> {
  const rows = await db
    .select({
      month: rateCorrections.month,
      effectiveFrom: rateCorrections.effectiveFrom,
      ratePct: rateCorrections.ratePct,
      reason: rateCorrections.reason,
    })
    .from(rateCorrections)
    .where(
      where.kind === "ibc"
        ? and(
            eq(rateCorrections.kind, "ibc"),
            isNull(rateCorrections.projectId),
            where.month ? eq(rateCorrections.month, where.month) : undefined,
          )
        : and(eq(rateCorrections.kind, "late_rate"), eq(rateCorrections.projectId, where.projectId)),
    )
    .orderBy(asc(rateCorrections.effectiveFrom), asc(rateCorrections.recordedAt));
  return rows.map((r) => ({ ...r, ratePct: plainPct(r.ratePct) }));
}

/** Tasa de mora, días de vencimiento y gracia y abono mínimo del proyecto de la sesión. */
export async function updateBillingSettings(
  db: Db,
  session: ProjectSession,
  input: BillingSettingsInput,
  today: string = todayInBogota(),
): Promise<void> {
  assertRole(session, WRITE_ROLES);
  await inTransaction(db, async (tx) => {
    const [row] = await tx
      .select({
        lateInterestRatePct: projects.lateInterestRatePct,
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
    const before = { ...row, lateInterestRatePct: row.lateInterestRatePct === null ? null : plainPct(row.lateInterestRatePct) };
    const unchanged = (Object.keys(input) as (keyof BillingSettingsInput)[]).every((k) => before[k] === input[k]);
    if (unchanged) return;
    if (
      before.lateInterestRatePct !== input.lateInterestRatePct &&
      (await usedUntil(tx, { kind: "late_rate", projectId: session.projectId })) !== null
    ) {
      throw new UserError(IN_USE_RATE, "lateInterestRatePct");
    }
    // Solo si la tasa cambia: si el IBC bajó después, la guardada no impide editar lo demás.
    if (before.lateInterestRatePct !== input.lateInterestRatePct) {
      const ibc = await currentIbc(tx, today);
      if (ibc === null) throw new UserError(MISSING_IBC, "lateInterestRatePct");
      const capPct = legalCapPct(ibc);
      if (exceedsCap(input.lateInterestRatePct, capPct)) {
        throw new UserError(capExceededMessage(capPct, ibc), "lateInterestRatePct");
      }
    }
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
  /** Tope de la mora del mes: 1,5 × IBC. */
  capPct: string | null;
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
    db.select({ month: ibcRates.month, ratePct: ibcRates.ratePct }).from(ibcRates).orderBy(desc(ibcRates.month)),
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
    listCorrections(db, { kind: "ibc" }),
  ]);
  const known = new Map(rows.map((r) => [r.month, r.ratePct]));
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
      const rate = known.get(month);
      return {
        month,
        ratePct: rate === undefined ? null : plainPct(rate),
        capPct: rate === undefined ? null : new Decimal(rate).times("1.5").toFixed(),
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
 * Registra (o corrige) el IBC certificado de un mes. Es nacional: afecta a
 * todos los proyectos, por eso va en la bitácora sin proyecto. Si un pago
 * aplicado ya lo usó, no se edita: se registra una corrección hacia adelante.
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
      .select({ ratePct: ibcRates.ratePct })
      .from(ibcRates)
      .where(eq(ibcRates.month, input.month))
      .for("update");
    const before = current ? { ratePct: plainPct(current.ratePct) } : undefined;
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
        .set({ ratePct: input.ratePct, recordedBy: session.authUserId, recordedAt: new Date() })
        .where(eq(ibcRates.month, input.month));
    } else {
      await tx.insert(ibcRates).values({ month: input.month, ratePct: input.ratePct, recordedBy: session.authUserId });
    }
    await recordAudit(tx, session, {
      projectId: null,
      action: current ? "ibc_rate.corrected" : "ibc_rate.recorded",
      entityType: "ibc_rate",
      entityId: input.month,
      ...(before ? { before } : {}),
      after: { ratePct: input.ratePct },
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
    const corrections = await listCorrections(tx, { kind: "ibc", month: input.month });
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

/** Corrección de la tasa de mora del proyecto de la sesión, desde `effectiveFrom`, solo hacia adelante. */
export async function recordLateRateCorrection(
  db: Db,
  session: ProjectSession,
  input: LateRateCorrectionInput,
  today: string = todayInBogota(),
): Promise<void> {
  assertRole(session, WRITE_ROLES);
  await inTransaction(db, async (tx) => {
    // Bloquea el proyecto: los pagos del proyecto también lo bloquean al aplicarse.
    const [project] = await tx
      .select({ rate: projects.lateInterestRatePct })
      .from(projects)
      .where(eq(projects.id, session.projectId))
      .for("update");
    if (!project) throw new UserError("El proyecto no existe.");
    const earliest = earliestCorrectionDay(today, await usedUntil(tx, { kind: "late_rate", projectId: session.projectId }));
    if (input.effectiveFrom < earliest) {
      throw new UserError(`La corrección solo puede regir desde el ${earliest}: no cambia lo ya liquidado.`, "effectiveFrom");
    }
    const corrections = await listCorrections(tx, { kind: "late_rate", projectId: session.projectId });
    const previous = valueAt(project.rate === null ? null : plainPct(project.rate), corrections, input.effectiveFrom);
    if (previous === input.ratePct) throw new UserError("Esa ya es la tasa vigente en esa fecha.", "ratePct");
    // Tope del mes de la fecha de vigencia, con el IBC que rige ese día.
    const month = formatPeriodDay(`${input.effectiveFrom.slice(0, 7)}-01`).toLowerCase();
    const ibc = await currentIbc(tx, input.effectiveFrom);
    if (ibc === null) {
      throw new UserError(
        `Registra primero el IBC certificado de ${month}: sin él no se puede comprobar que la tasa no supere el tope legal (1,5 × IBC).`,
        "effectiveFrom",
      );
    }
    const capPct = legalCapPct(ibc);
    if (exceedsCap(input.ratePct, capPct)) {
      throw new UserError(capExceededMessage(capPct, ibc, month), "ratePct");
    }
    // Id generado aquí: MariaDB no tiene `returning` en Drizzle.
    const row = { id: crypto.randomUUID() };
    await tx.insert(rateCorrections).values({
      id: row.id,
      kind: "late_rate",
      projectId: session.projectId,
      ratePct: input.ratePct,
      effectiveFrom: input.effectiveFrom,
      reason: input.reason,
      recordedBy: session.authUserId,
    });
    await recordAudit(tx, session, {
      projectId: session.projectId,
      action: "project.late_rate_correction_recorded",
      entityType: "project",
      entityId: session.projectId,
      before: { lateInterestRatePct: previous, effectiveFrom: input.effectiveFrom },
      after: { lateInterestRatePct: input.ratePct, effectiveFrom: input.effectiveFrom, reason: input.reason, correctionId: row.id },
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
