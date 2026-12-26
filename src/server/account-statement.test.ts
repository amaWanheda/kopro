import { extractText, getDocumentProxy } from "unpdf";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { brand } from "@/config/brand";
import { manualAdjustmentSchema } from "@/lib/validation/adjustments";
import { defaultStatementPeriod, parseStatementPeriod, periodDays } from "@/lib/validation/account-statement";
import { creditApplicationPreviewSchema, creditApplicationSchema } from "@/lib/validation/lot-credits";
import { ADMIN, DIC, L1, L2, L3, NOV, NOW, OCT, P2, R1, residentSession, seedPaymentsFixture, TODAY, TOTAL, P1 } from "@/test/payments-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { EVENTS_SECRET, signedWompiEvent, wompiTransaction } from "@/test/wompi-webhook";

import {
  type AccountStatement,
  getResidentAccountStatement,
  getStaffAccountStatement,
  residentStatementForDownload,
  staffStatementForDownload,
  StatementUnavailableError,
} from "./account-statement";
import { renderStatementPdf, STATEMENT_DISCLAIMER } from "./account-statement-pdf";
import { recordManualAdjustment } from "./adjustments";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { applyLotCredit, previewCreditApplication } from "./lot-credits";
import { createPaymentIntent } from "./payments/intents";
import { BALANCE_UNAVAILABLE, getResidentBalance } from "./payments/lot-fees";
import { handleWompiWebhook } from "./payments/webhook";
import type { WompiTransaction } from "./payments/wompi/client";
import { ForbiddenError } from "./session";

const shared = sharedTestDb();

let sql: TestSql;
let db: Db;
let wompi: Map<string, WompiTransaction>;

const PERIOD = defaultStatementPeriod(TODAY);

const staff = (role: ProjectSession["role"] = "admin", over: Partial<ProjectSession> = {}): ProjectSession => ({
  authUserId: ADMIN,
  userName: "Ana",
  role,
  projectId: P1,
  projectName: "Proyecto A",
  ...over,
});

const rows = async <T = Record<string, unknown>>(statement: string) => (await sql.query<T>(statement)).rows;

async function wompiSays(tx: WompiTransaction) {
  wompi.set(tx.id, tx);
  const status = await handleWompiWebhook(
    db,
    signedWompiEvent({ ...tx, status: tx.status.toUpperCase() }, { timestamp: Math.floor(NOW.getTime() / 1000) }),
    null,
    { eventsSecret: EVENTS_SECRET, environment: "sandbox", getTransaction: async (id) => wompi.get(id) ?? null },
  );
  expect(status).toBe(200);
}

/** Laura abona `amount` el 18/12 por Wompi; devuelve la transacción para poder anularla. */
async function pay(amount: number, reference: string): Promise<WompiTransaction> {
  await createPaymentIntent(db, residentSession(), { mode: "partial", amount }, { today: TODAY, now: NOW, newReference: () => reference });
  const tx = wompiTransaction({ id: `tx-${reference}`, reference, amountInCents: amount * 100 });
  await wompiSays(tx);
  return tx;
}

async function staffStatement(lotId = L1, period = PERIOD, session = staff()): Promise<AccountStatement> {
  const result = await getStaffAccountStatement(db, session, lotId, period, TODAY);
  if (!result?.ok) throw new Error("debería calcular el estado de cuenta");
  return result.statement;
}

const fee = (statement: AccountStatement, feeId: string) => statement.fees.find((f) => f.feeId === feeId);
const pendingSum = (statement: AccountStatement) =>
  statement.fees.reduce((total, f) => total + f.pendingCapital + f.pendingInterest, 0);

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  wompi = new Map();
  await seedPaymentsFixture(sql);
  vi.restoreAllMocks();
});

describe("periodo del estado de cuenta", () => {
  it("por defecto, los últimos 12 meses; los valores inválidos toman el defecto y al revés se ordenan", () => {
    expect(PERIOD).toEqual({ from: "2026-01", to: "2026-12" });
    expect(parseStatementPeriod({}, TODAY)).toEqual(PERIOD);
    expect(parseStatementPeriod({ from: "2026-13", to: "basura" }, TODAY)).toEqual(PERIOD);
    expect(parseStatementPeriod({ from: "2026-12", to: "2026-10" }, TODAY)).toEqual({ from: "2026-10", to: "2026-12" });
    expect(parseStatementPeriod({ from: ["2026-11", "2026-01"] }, TODAY)).toEqual({ from: "2026-11", to: "2026-12" });
    expect(periodDays({ from: "2026-02", to: "2028-02" })).toEqual({ fromDay: "2026-02-01", toDay: "2028-02-29" });
  });
});

describe("estado de cuenta", () => {
  it("sin pagos: cuotas con mora causada; el total es exactamente el del portal", async () => {
    const statement = await staffStatement();
    const portal = await getResidentBalance(db, residentSession(), TODAY);
    expect(statement.summary).toEqual({ capital: portal.capital, interest: portal.interest, total: portal.total, credit: portal.credit });
    expect(statement.summary.total).toBe(TOTAL);
    expect(pendingSum(statement)).toBe(statement.summary.total);
    expect(statement.fees.map((f) => [f.feeId, f.amount, f.adjustments, f.accruedInterest, f.paid, f.pendingCapital, f.pendingInterest])).toEqual([
      [OCT, 348_000, 0, 16_600, 0, 348_000, 16_600],
      [NOV, 348_000, 0, 10_002, 0, 348_000, 10_002],
      [DIC, 348_000, 0, 3_618, 0, 348_000, 3_618],
    ]);
    expect(statement).toMatchObject({
      projectName: "Proyecto A",
      lot: { id: L1, blockNumber: "4", lotNumber: "12" },
      residentNames: ["Laura Gómez"],
      asOf: TODAY,
      upcoming: [],
      payments: [],
      paymentsTotal: 0,
    });
  });

  it("cuota pagada, parcial y con mora: lo pagado se imputa primero a la mora y la más antigua", async () => {
    await pay(400_000, "KP-1");
    const statement = await staffStatement();
    expect(statement.summary.total).toBe((await getResidentBalance(db, residentSession(), TODAY)).total);
    expect(statement.summary.total).toBe(TOTAL - 400_000);
    expect(pendingSum(statement)).toBe(statement.summary.total);
    expect(fee(statement, OCT)).toMatchObject({ paid: 364_600, pendingCapital: 0, pendingInterest: 0 });
    expect(fee(statement, NOV)).toMatchObject({ paid: 31_782, pendingCapital: 326_220, pendingInterest: 0 });
    expect(fee(statement, DIC)).toMatchObject({ paid: 3_618, accruedInterest: 3_618, pendingCapital: 348_000, pendingInterest: 0 });
    expect(statement.payments).toEqual([
      expect.objectContaining({ reference: "KP-1", amount: 400_000, status: "applied", receiptNumber: expect.any(Number) }),
    ]);
    expect(statement.paymentsTotal).toBe(400_000);
    // Sin el nombre de quien pagó.
    expect(statement.payments[0]).not.toHaveProperty("residentName");
  });

  it("con ajuste y saldo a favor aplicado: valor, ajustes y lo aplicado; el saldo a favor no rebaja el total", async () => {
    await pay(1_000_000, "KP-1");
    await recordManualAdjustment(
      db,
      staff(),
      manualAdjustmentSchema.parse({ feeId: OCT, lotId: L1, amount: "-48.000", reason: "Corrección del acta" }),
      NOW,
    );
    const before = await staffStatement();
    expect(before.adjustments).toEqual([
      expect.objectContaining({ kind: "manual", amount: -48_000, reason: "Corrección del acta", fee: { period: "2026-10-01", kind: "ordinary" } }),
    ]);
    const [credit] = before.credits;
    if (!credit) throw new Error("el ajuste debería dejar saldo a favor");
    expect(credit).toMatchObject({ origin: { kind: "adjustment", reason: "Corrección del acta" }, applied: 0, refunded: 0 });
    expect(before.summary.credit).toBe(credit.available);
    // El saldo a favor no se descuenta del total.
    expect(before.summary.total).toBe((await getResidentBalance(db, residentSession(), TODAY)).total);
    expect(before.summary.total).toBe(74_220);

    const plan = await previewCreditApplication(
      db,
      staff(),
      creditApplicationPreviewSchema.parse({ lotId: L1, creditId: credit.id, amount: String(credit.available) }),
      NOW,
    );
    await applyLotCredit(
      db,
      staff(),
      creditApplicationSchema.parse({
        lotId: L1,
        creditId: credit.id,
        amount: String(credit.available),
        expected: plan.lines.map((l) => ({ feeId: l.feeId, interest: l.interest, capital: l.capital })),
      }),
      NOW,
    );

    const after = await staffStatement();
    expect(fee(after, OCT)).toMatchObject({ amount: 348_000, adjustments: -48_000 });
    expect(fee(after, DIC)).toMatchObject({ creditApplied: credit.available, pendingCapital: 74_220 - credit.available });
    expect(after.credits).toEqual([
      expect.objectContaining({ id: credit.id, applied: credit.available, available: 0, movements: [expect.objectContaining({ kind: "application" })] }),
    ]);
    expect(after.summary).toMatchObject({ total: 74_220 - credit.available, credit: 0 });
    expect(after.summary.total).toBe((await getResidentBalance(db, residentSession(), TODAY)).total);
    expect(pendingSum(after)).toBe(after.summary.total);
  });

  it("un pago anulado se muestra como anulado y no suma; la deuda vuelve", async () => {
    const tx = await pay(400_000, "KP-1");
    await wompiSays({ ...tx, status: "voided" });
    const statement = await staffStatement();
    expect(statement.payments).toEqual([expect.objectContaining({ reference: "KP-1", status: "reversed", amount: 400_000 })]);
    expect(statement.paymentsTotal).toBe(0);
    expect(statement.summary.total).toBe(TOTAL);
    expect(statement.adjustments).toEqual([expect.objectContaining({ kind: "payment_reversal", paymentReference: "KP-1" })]);
  });

  it("una cuota anterior al periodo con deuda siempre está, para que el detalle explique el total", async () => {
    const statement = await staffStatement(L1, { from: "2026-12", to: "2026-12" });
    expect(statement.fees.map((f) => [f.feeId, f.beforePeriod])).toEqual([
      [OCT, true],
      [NOV, true],
      [DIC, false],
    ]);
    expect(pendingSum(statement)).toBe(statement.summary.total);

    // Pagada octubre, fuera del periodo ya no aparece; los pagos se filtran por su fecha.
    await pay(400_000, "KP-1");
    const paid = await staffStatement(L1, { from: "2026-12", to: "2026-12" });
    expect(paid.fees.map((f) => f.feeId)).toEqual([NOV, DIC]);
    expect(paid.payments).toHaveLength(1);
    expect((await staffStatement(L1, { from: "2026-01", to: "2026-11" })).payments).toEqual([]);
  });

  it("las cuotas aún no cobrables van aparte y no suman", async () => {
    const ENE = "40000000-0000-4000-8000-000000000013";
    await sql.exec(`insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by, created_at) values
      ('${ENE}', '${P1}', '${L1}', '2027-01-01', 'ordinary', 348000, 'Acta 12', '${ADMIN}', '2026-12-18 12:00:00')`);
    const statement = await staffStatement();
    expect(statement.upcoming.map((f) => [f.feeId, f.pendingCapital])).toEqual([[ENE, 348_000]]);
    expect(statement.fees.map((f) => f.feeId)).not.toContain(ENE);
    expect(statement.summary.total).toBe(TOTAL);
  });

  it("si falta el IBC de un mes, no hay saldo: el panel dice cuál y el portal da el mensaje genérico con alerta", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await getStaffAccountStatement(db, staff(), L2, PERIOD, TODAY)).toEqual({
      ok: false,
      missingParameter: "Falta registrar el IBC certificado de 2026-09.",
    });
    await expect(staffStatementForDownload(db, staff(), L2, PERIOD, TODAY)).rejects.toThrow(StatementUnavailableError);

    await sql.exec(`delete from ibc_rates where month = '2026-12-01'`);
    expect(await getResidentAccountStatement(db, residentSession(), PERIOD, TODAY)).toEqual({ ok: false, message: BALANCE_UNAVAILABLE });
    expect(await rows(`select kind, reason, lot_id from payment_alerts`)).toEqual([
      { kind: "missing_parameter", reason: "Falta registrar el IBC certificado de 2026-12.", lot_id: L1 },
    ]);
    await expect(residentStatementForDownload(db, residentSession(), PERIOD, TODAY)).rejects.toThrow(StatementUnavailableError);
    expect(await rows(`select action from audit_log where action = 'account_statement.downloaded'`)).toEqual([]);
  });
});

describe("permisos y aislamiento", () => {
  it("un lote de otro proyecto no se abre", async () => {
    expect(await getStaffAccountStatement(db, staff(), L3, PERIOD, TODAY)).toBeNull();
    expect(await getStaffAccountStatement(db, staff("admin", { projectId: P2 }), L1, PERIOD, TODAY)).toBeNull();
    expect(await getStaffAccountStatement(db, staff(), "no-es-un-id", PERIOD, TODAY)).toBeNull();
    await expect(staffStatementForDownload(db, staff(), L3, PERIOD, TODAY)).rejects.toThrow(StatementUnavailableError);
  });

  it("el portal usa siempre el lote de la sesión", async () => {
    const result = await getResidentAccountStatement(db, residentSession(), PERIOD, TODAY);
    if (!result.ok) throw new Error("debería calcular el estado de cuenta");
    expect(result.statement.lot.id).toBe(L1);
    expect(result.statement.residentNames).toEqual(["Laura"]);
  });

  it.each(["superadmin", "admin", "consejo", "contador"] as const)("%s ve el estado de cuenta", async (role) => {
    expect((await staffStatement(L1, PERIOD, staff(role))).lot.id).toBe(L1);
  });

  it("solo superadmin, admin y contador descargan; el consejo no; cada descarga queda en audit_log sin datos personales", async () => {
    await expect(staffStatementForDownload(db, staff("consejo"), L1, PERIOD, TODAY)).rejects.toThrow(ForbiddenError);
    for (const role of ["superadmin", "admin", "contador"] as const) {
      expect((await staffStatementForDownload(db, staff(role), L1, PERIOD, TODAY)).lot.id).toBe(L1);
    }
    await residentStatementForDownload(db, residentSession(), PERIOD, TODAY);
    await expect(getResidentAccountStatement(db, { ...residentSession(), role: "admin" } as never, PERIOD, TODAY)).rejects.toThrow(ForbiddenError);

    const audit = await rows<{ actor_type: string; actor_resident_id: string | null; entity_type: string; entity_id: string; after: unknown }>(
      `select actor_type, actor_resident_id, entity_type, entity_id, after from audit_log where action = 'account_statement.downloaded' order by created_at, actor_type`,
    );
    expect(audit).toHaveLength(4);
    for (const entry of audit) {
      expect(entry).toMatchObject({ entity_type: "lot", entity_id: L1 });
      const after = typeof entry.after === "string" ? JSON.parse(entry.after) : entry.after;
      expect(after).toEqual({ from: PERIOD.from, to: PERIOD.to, asOf: TODAY });
    }
    expect(audit.filter((a) => a.actor_type === "resident").map((a) => a.actor_resident_id)).toEqual([R1]);
  });
});

describe("PDF", () => {
  it("se genera paginado, con el aviso, y sin cédula, teléfono ni correo", async () => {
    await sql.exec(`update residents set document_last4 = '7319', phone = '+573001234567', email = 'laura@correo.test' where id = '${R1}'`);
    await pay(400_000, "KP-1");
    const statement = await staffStatementForDownload(db, staff(), L1, PERIOD, TODAY);
    const pdf = await renderStatementPdf(statement, brand);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");

    const { text, totalPages } = await extractText(await getDocumentProxy(new Uint8Array(pdf)), { mergePages: true });
    const flat = text.replace(/\s+/g, " ");
    expect(flat).toContain(STATEMENT_DISCLAIMER);
    expect(flat).toContain(`Página 1 de ${totalPages}`);
    expect(flat).toContain("Laura Gómez");
    expect(flat).toContain("Manzana 4 · Lote 12");
    expect(flat).toContain("KP-1");
    for (const secret of ["7319", "3001234567", "laura@correo.test", "a".repeat(64)]) expect(flat).not.toContain(secret);
  });

  it("con muchos movimientos pasa a varias páginas y cada una dice «Página N de M»", async () => {
    const statement = await staffStatement();
    const many: AccountStatement = {
      ...statement,
      payments: Array.from({ length: 80 }, (_, i) => ({
        id: `p${i}`,
        date: NOW,
        reference: `KP-${i}`,
        receiptNumber: i + 1,
        amount: 1_000,
        status: "applied" as const,
        reversalReason: null,
        credit: 0,
      })),
    };
    const { text, totalPages } = await extractText(await getDocumentProxy(new Uint8Array(await renderStatementPdf(many, brand))), {
      mergePages: false,
    });
    expect(totalPages).toBeGreaterThan(1);
    text.forEach((page, i) => expect(page.replace(/\s+/g, " ")).toContain(`Página ${i + 1} de ${totalPages}`));
  });
});
