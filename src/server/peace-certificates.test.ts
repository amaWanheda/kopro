import { crc32, deflateSync } from "node:zlib";

import { extractText, getDocumentProxy } from "unpdf";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { brand } from "@/config/brand";
import { manualAdjustmentSchema } from "@/lib/validation/adjustments";
import { ADMIN, DIC, handOverL1ToPedro, L1, L2, L3, NOV, NOW, OCT, P1, P2, pedroSession, R1, R2, residentSession, seedPaymentsFixture, TODAY, TOTAL } from "@/test/payments-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { EVENTS_SECRET, signedWompiEvent, wompiTransaction } from "@/test/wompi-webhook";

import { recordManualAdjustment } from "./adjustments";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { UserError } from "./errors";
import type { FeeBalance } from "./payments/balance";
import { createPaymentIntent } from "./payments/intents";
import { BALANCE_UNAVAILABLE } from "./payments/lot-fees";
import { handleWompiWebhook } from "./payments/webhook";
import type { WompiTransaction } from "./payments/wompi/client";
import { certificateText, renderCertificatePdf } from "./peace-certificate-pdf";
import {
  CertificateUnavailableError,
  certificateValidUntil,
  getResidentPeaceStatus,
  getSignerPreview,
  getStaffPeaceCheck,
  issueResidentCertificate,
  issueStaffCertificate,
  listCertificates,
  PEACE_UNAVAILABLE,
  peaceBlockers,
  residentCertificateForDownload,
  saveCertificateSigner,
  staffCertificateForDownload,
} from "./peace-certificates";
import { ForbiddenError } from "./session";
import { validateSignaturePng } from "./signature-png";

const shared = sharedTestDb();

let sql: TestSql;
let db: Db;
let wompi: Map<string, WompiTransaction>;

const staff = (role: ProjectSession["role"] = "admin", over: Partial<ProjectSession> = {}): ProjectSession => ({
  authUserId: ADMIN,
  userName: "Ana",
  role,
  projectId: P1,
  projectName: "Proyecto A",
  ...over,
});

const rows = async <T = Record<string, unknown>>(statement: string) => (await sql.query<T>(statement)).rows;

/** PNG RGBA de 8 bits, real (con CRC y datos comprimidos). */
function makePng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.writeUInt8(8, 8); // profundidad
  header.writeUInt8(6, 9); // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height, 0);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const SIGNATURE = makePng(300, 100);
const SIGNER = { name: "Firmante de Prueba", title: "Jefe de administración" };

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

/** Laura paga `amount` el 18/12 por Wompi; devuelve la transacción para poder anularla. */
async function pay(amount: number, reference: string): Promise<WompiTransaction> {
  await createPaymentIntent(db, residentSession(), { mode: amount === TOTAL ? "total" : "partial", amount }, { today: TODAY, now: NOW, newReference: () => reference });
  const tx = wompiTransaction({ id: `tx-${reference}`, reference, amountInCents: amount * 100 });
  await wompiSays(tx);
  return tx;
}

const withSigner = (session = staff()) => saveCertificateSigner(db, session, SIGNER, SIGNATURE);

const fee = (over: Partial<FeeBalance> & Pick<FeeBalance, "dueDate">): FeeBalance => ({
  feeId: "f",
  period: `${over.dueDate.slice(0, 7)}-01`,
  kind: "ordinary",
  interest: 0,
  capital: 0,
  graceUntil: over.dueDate,
  creditApplied: 0,
  ...over,
});

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  wompi = new Map();
  await seedPaymentsFixture(sql);
  vi.restoreAllMocks();
});

describe("cuándo se puede emitir (función pura)", () => {
  it("lote al día: nada lo impide", () => {
    expect(peaceBlockers([], TODAY)).toEqual([]);
  });

  it("cuota vencida, solo mora pendiente, multa y extraordinaria vencidas lo impiden", () => {
    const blockers = peaceBlockers(
      [
        fee({ feeId: "ord", dueDate: "2026-11-01", capital: 348_000, interest: 10_002 }),
        fee({ feeId: "mora", dueDate: "2026-10-01", capital: 0, interest: 1 }),
        fee({ feeId: "multa", kind: "fine", dueDate: "2026-12-01", capital: 50_000 }),
        fee({ feeId: "extra", kind: "extraordinary", dueDate: "2026-12-01", capital: 1 }),
      ],
      TODAY,
    );
    expect(blockers.map((b) => b.feeId)).toEqual(["ord", "mora", "multa", "extra"]);
  });

  it("una cuota visible que vence mañana no lo impide; una que vence hoy sí", () => {
    expect(peaceBlockers([fee({ dueDate: "2026-12-19", capital: 348_000 })], TODAY)).toEqual([]);
    expect(peaceBlockers([fee({ dueDate: TODAY, capital: 348_000 })], TODAY)).toHaveLength(1);
  });
});

describe("vigencia", () => {
  const terms = { dueDay: 1, graceDay: 5 };
  it("hasta el día anterior al próximo vencimiento, incluido: a fin de año, el 31 de diciembre", () => {
    expect(certificateValidUntil("2026-12-26", terms)).toBe("2026-12-31");
    expect(certificateValidUntil("2026-12-31", terms)).toBe("2026-12-31");
  });

  it("emitido el mismo día 1 (cuota ya pagada), vale hasta el último día de ese mes", () => {
    expect(certificateValidUntil("2027-01-01", terms)).toBe("2027-01-31");
    expect(certificateValidUntil("2027-02-01", terms)).toBe("2027-02-28");
  });

  it("con otro día de vencimiento y sus correcciones", () => {
    expect(certificateValidUntil("2026-12-10", { dueDay: 15, graceDay: 20 })).toBe("2026-12-14");
    // La víspera del vencimiento vale solo ese día.
    expect(certificateValidUntil("2026-12-14", { dueDay: 15, graceDay: 20 })).toBe("2026-12-14");
    expect(certificateValidUntil("2026-12-15", { dueDay: 15, graceDay: 20 })).toBe("2027-01-14");
    expect(
      certificateValidUntil("2026-12-20", { dueDay: 1, graceDay: 5, feeDayCorrections: [{ from: "2027-01-01", dueDay: 10, graceDay: 12 }] }),
    ).toBe("2027-01-09");
  });
});

describe("emisión en el panel", () => {
  it("lote al día: emite con consecutivo, copia de los datos y registro sin nombres", async () => {
    await withSigner();
    await pay(TOTAL, "KP-1");
    const check = await getStaffPeaceCheck(db, staff(), L1, TODAY);
    expect(check).toMatchObject({ resident: { id: R1, name: "Laura Gómez" }, debt: { ok: true, blockers: [] }, validUntil: "2026-12-31" });

    const certificate = await issueStaffCertificate(db, staff(), L1, TODAY);
    expect(certificate).toMatchObject({ number: 1, validUntil: "2026-12-31", reused: false });
    expect(await rows(`select number, resident_id, resident_name, block_number, lot_number, issued_on, valid_until, issued_by_user_id, issued_by_resident_id from peace_certificates`)).toEqual([
      {
        number: 1,
        resident_id: R1,
        resident_name: "Laura Gómez",
        block_number: "4",
        lot_number: "12",
        issued_on: expect.anything(),
        valid_until: expect.anything(),
        issued_by_user_id: ADMIN,
        issued_by_resident_id: null,
      },
    ]);
    const [audit] = await rows<{ after: unknown }>(`select after from audit_log where action = 'peace_certificate.issued'`);
    const after = JSON.stringify(audit?.after);
    expect(after).not.toContain("Laura");
    expect(after).not.toContain(SIGNER.name);

    // Dos clics seguidos no gastan dos números.
    expect(await issueStaffCertificate(db, staff(), L1, TODAY)).toMatchObject({ id: certificate.id, number: 1, reused: true });
  });

  it("emitido la víspera del vencimiento: vale solo ese día", async () => {
    await withSigner();
    await pay(TOTAL, "KP-1");
    const certificate = await issueStaffCertificate(db, staff(), L1, "2026-12-31");
    expect(certificate).toMatchObject({ validUntil: "2026-12-31", reused: false });
    expect(await rows(`select cast(issued_on as char) as issued_on, cast(valid_until as char) as valid_until from peace_certificates`)).toEqual([
      { issued_on: "2026-12-31", valid_until: "2026-12-31" },
    ]);
  });

  it("cuota vencida: no emite y dice cuáles lo impiden", async () => {
    await withSigner();
    const check = await getStaffPeaceCheck(db, staff(), L1, TODAY);
    expect(check?.debt).toEqual({
      ok: true,
      blockers: [
        expect.objectContaining({ feeId: OCT, capital: 348_000, interest: 16_600 }),
        expect.objectContaining({ feeId: NOV }),
        expect.objectContaining({ feeId: DIC }),
      ],
    });
    await expect(issueStaffCertificate(db, staff(), L1, TODAY)).rejects.toThrow("El lote tiene cuotas vencidas con saldo pendiente.");
    expect(await rows(`select id from peace_certificates`)).toEqual([]);
  });

  it("un saldo a favor no compensa la deuda", async () => {
    await withSigner();
    await pay(1_000_000, "KP-1");
    await recordManualAdjustment(
      db,
      staff(),
      manualAdjustmentSchema.parse({ feeId: OCT, lotId: L1, amount: "-48.000", reason: "Corrección del acta" }),
      NOW,
    );
    const [credit] = await rows<{ amount: number }>(`select amount from lot_credits where adjustment_id is not null`);
    expect(credit?.amount).toBeGreaterThan(0);
    await expect(issueStaffCertificate(db, staff(), L1, TODAY)).rejects.toThrow(UserError);
  });

  it("si falta el IBC, no emite y explica qué falta", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await withSigner();
    await sql.exec(`insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P1}', '${L2}', '${R2}', 'owner')`);
    const check = await getStaffPeaceCheck(db, staff(), L2, TODAY);
    expect(check?.debt).toEqual({ ok: false, missingParameter: "Falta registrar el IBC certificado de 2026-09." });
    await expect(issueStaffCertificate(db, staff(), L2, TODAY)).rejects.toThrow("Falta registrar el IBC certificado de 2026-09.");
  });

  it("sin firmante no emite", async () => {
    await pay(TOTAL, "KP-1");
    expect((await getStaffPeaceCheck(db, staff(), L1, TODAY))?.signer).toBeNull();
    await expect(issueStaffCertificate(db, staff(), L1, TODAY)).rejects.toThrow(/firmante/);
  });

  it("un lote sin residente no emite", async () => {
    await withSigner();
    await sql.exec(`
      insert into lots (id, project_id, block_number, lot_number, area_m2, location) values ('20000000-0000-4000-8000-000000000009', '${P1}', '9', '1', 90, 'middle');
    `);
    const lot = "20000000-0000-4000-8000-000000000009";
    expect(await getStaffPeaceCheck(db, staff(), lot, TODAY)).toMatchObject({ resident: null, debt: { ok: true, blockers: [] } });
    await expect(issueStaffCertificate(db, staff(), lot, TODAY)).rejects.toThrow("El lote no tiene residente.");
  });

  it("dos emisiones a la vez dan un solo certificado", async () => {
    await withSigner();
    await pay(TOTAL, "KP-1");
    const [a, b] = await Promise.all([issueStaffCertificate(db, staff(), L1, TODAY), issueStaffCertificate(db, staff(), L1, TODAY)]);
    expect(a.id).toBe(b.id);
    expect(await rows(`select number from peace_certificates`)).toEqual([{ number: 1 }]);
  });

  it("consecutivos independientes por proyecto; un lote de otro proyecto no se abre", async () => {
    const L4 = "20000000-0000-4000-8000-000000000004";
    const R3 = "30000000-0000-4000-8000-000000000003";
    await sql.exec(`
      insert into staff_project_access (user_id, project_id) values ('${ADMIN}', '${P2}');
      insert into lots (id, project_id, block_number, lot_number, area_m2, location) values ('${L4}', '${P2}', '1', '1', 90, 'middle');
      insert into residents (id, project_id, full_name, document_hash, document_last4) values ('${R3}', '${P2}', 'Marta Díaz', '${"c".repeat(64)}', '1111');
      insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P2}', '${L4}', '${R3}', 'owner');
    `);
    const p2 = staff("admin", { projectId: P2, projectName: "Proyecto B" });
    await withSigner();
    await withSigner(p2);
    await pay(TOTAL, "KP-1");
    expect((await issueStaffCertificate(db, staff(), L1, TODAY)).number).toBe(1);
    const other = await issueStaffCertificate(db, p2, L4, TODAY);
    expect(other.number).toBe(1);

    expect(await getStaffPeaceCheck(db, staff(), L3, TODAY)).toBeNull();
    expect(await getStaffPeaceCheck(db, staff(), "no-es-un-id", TODAY)).toBeNull();
    await expect(issueStaffCertificate(db, staff(), L4, TODAY)).rejects.toThrow("El lote no existe.");
    await expect(staffCertificateForDownload(db, staff(), other.id, TODAY)).rejects.toMatchObject({ status: 404 });
    expect((await listCertificates(db, staff(), 1, TODAY)).rows.map((r) => r.number)).toEqual([1]);
  });
});

describe("descarga", () => {
  it("solo mientras está vigente y el lote no debe nada: un pago anulado después de emitir lo invalida", async () => {
    await withSigner();
    const tx = await pay(TOTAL, "KP-1");
    const certificate = await issueStaffCertificate(db, staff(), L1, TODAY);
    expect((await staffCertificateForDownload(db, staff(), certificate.id, TODAY)).number).toBe(1);
    // Vale el 31/12; el 1/1 ya venció.
    expect((await staffCertificateForDownload(db, staff(), certificate.id, "2026-12-31")).number).toBe(1);
    await expect(staffCertificateForDownload(db, staff(), certificate.id, "2027-01-01")).rejects.toMatchObject({ status: 409 });

    await wompiSays({ ...tx, status: "voided" });
    await expect(staffCertificateForDownload(db, staff(), certificate.id, TODAY)).rejects.toThrow(CertificateUnavailableError);
    await expect(residentCertificateForDownload(db, residentSession(), certificate.id, TODAY)).rejects.toMatchObject({ status: 409 });
    expect((await listCertificates(db, staff(), 1, TODAY)).rows).toEqual([expect.objectContaining({ number: 1, status: "valid" })]);
    expect((await listCertificates(db, staff(), 1, "2027-01-01")).rows).toEqual([expect.objectContaining({ status: "expired" })]);
  });

  it("cambio de residente: el certificado anterior ya no se descarga y el nuevo residente recibe otro", async () => {
    await withSigner();
    await pay(TOTAL, "KP-1");
    const laura = await issueResidentCertificate(db, residentSession(), TODAY);
    if (!laura.ok) throw new Error("debería emitir");
    await handOverL1ToPedro(sql);
    await expect(staffCertificateForDownload(db, staff(), laura.certificate.id, TODAY)).rejects.toMatchObject({ status: 409 });
    await expect(residentCertificateForDownload(db, pedroSession(), laura.certificate.id, TODAY)).rejects.toMatchObject({ status: 404 });
    // Laura ya no es la residente del lote: el portal le da el mensaje genérico.
    expect(await getResidentPeaceStatus(db, residentSession(), TODAY)).toEqual({ kind: "unavailable", message: PEACE_UNAVAILABLE });

    const pedro = await issueResidentCertificate(db, pedroSession(), TODAY);
    expect(pedro).toMatchObject({ ok: true, certificate: { number: 2, reused: false } });
    if (!pedro.ok) throw new Error("debería emitir");
    expect((await residentCertificateForDownload(db, pedroSession(), pedro.certificate.id, TODAY)).residentName).toBe("Pedro Ruiz");
  });

  it("el residente emite y descarga el suyo; un cambio de firmante crea otro número y el anterior conserva su firma", async () => {
    await withSigner();
    await pay(TOTAL, "KP-1");
    expect(await getResidentPeaceStatus(db, residentSession(), TODAY)).toEqual({ kind: "eligible", validUntil: "2026-12-31" });
    const first = await issueResidentCertificate(db, residentSession(), TODAY);
    if (!first.ok) throw new Error("debería emitir");
    const document = await residentCertificateForDownload(db, residentSession(), first.certificate.id, TODAY);
    expect(document).toMatchObject({ number: 1, signer: { name: SIGNER.name, title: SIGNER.title } });
    expect(document.signer.png.equals(SIGNATURE)).toBe(true);

    await saveCertificateSigner(db, staff(), { name: "Otra Persona", title: "Gerente" }, makePng(200, 80));
    const second = await issueResidentCertificate(db, residentSession(), TODAY);
    expect(second).toMatchObject({ ok: true, certificate: { number: 2, reused: false } });
    expect((await residentCertificateForDownload(db, residentSession(), first.certificate.id, TODAY)).signer.name).toBe(SIGNER.name);

    const audit = await rows<{ action: string; actor_type: string; actor_resident_id: string | null }>(
      `select action, actor_type, actor_resident_id from audit_log where action like 'peace_certificate.%' order by created_at, action`,
    );
    expect(audit.filter((a) => a.action === "peace_certificate.issued").map((a) => a.actor_resident_id)).toEqual([R1, R1]);
    expect(audit.filter((a) => a.action === "peace_certificate.downloaded")).toHaveLength(2);
  });

  it("el portal: con deuda dice qué debe; sin firmante o sin IBC, mensaje genérico (con alerta)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await getResidentPeaceStatus(db, residentSession(), TODAY)).toEqual({ kind: "unavailable", message: PEACE_UNAVAILABLE });
    await withSigner();
    const status = await getResidentPeaceStatus(db, residentSession(), TODAY);
    expect(status.kind === "debt" && status.blockers.map((b) => b.feeId)).toEqual([OCT, NOV, DIC]);
    expect(await issueResidentCertificate(db, residentSession(), TODAY)).toMatchObject({ ok: false, status: { kind: "debt" } });

    await sql.exec(`delete from ibc_rates where month = '2026-12-01'`);
    expect(await getResidentPeaceStatus(db, residentSession(), TODAY)).toEqual({ kind: "unavailable", message: BALANCE_UNAVAILABLE });
    expect(await issueResidentCertificate(db, residentSession(), TODAY)).toEqual({ ok: false, status: { kind: "unavailable", message: BALANCE_UNAVAILABLE } });
    expect(await rows(`select kind, reason, lot_id from payment_alerts where kind = 'missing_parameter'`)).toEqual([
      { kind: "missing_parameter", reason: "Falta registrar el IBC certificado de 2026-12.", lot_id: L1 },
    ]);
    expect(await rows(`select id from peace_certificates`)).toEqual([]);
  });
});

describe("permisos", () => {
  it("emitir y cambiar el firmante: superadmin y admin; descargar: los que exportan; ver la lista: todos", async () => {
    for (const role of ["consejo", "contador"] as const) {
      await expect(saveCertificateSigner(db, staff(role), SIGNER, SIGNATURE)).rejects.toThrow(ForbiddenError);
      await expect(issueStaffCertificate(db, staff(role), L1, TODAY)).rejects.toThrow(ForbiddenError);
    }
    await withSigner(staff("superadmin"));
    await pay(TOTAL, "KP-1");
    const certificate = await issueStaffCertificate(db, staff("superadmin"), L1, TODAY);
    await expect(staffCertificateForDownload(db, staff("consejo"), certificate.id, TODAY)).rejects.toThrow(ForbiddenError);
    for (const role of ["superadmin", "admin", "contador"] as const) {
      expect((await staffCertificateForDownload(db, staff(role), certificate.id, TODAY)).id).toBe(certificate.id);
    }
    for (const role of ["superadmin", "admin", "consejo", "contador"] as const) {
      expect((await listCertificates(db, staff(role), 1, TODAY)).total).toBe(1);
      expect(await getStaffPeaceCheck(db, staff(role), L1, TODAY)).not.toBeNull();
    }
    // La imagen solo la ve quien puede cambiarla.
    expect((await getSignerPreview(db, staff("admin")))?.imageDataUrl).toMatch(/^data:image\/png;base64,/);
    expect((await getSignerPreview(db, staff("consejo")))?.imageDataUrl).toBeNull();
    await expect(issueResidentCertificate(db, { ...residentSession(), role: "admin" } as never, TODAY)).rejects.toThrow(ForbiddenError);

    const changes = await rows<{ after: unknown }>(`select after from audit_log where action = 'certificate_signer.changed'`);
    expect(changes).toHaveLength(1);
    expect(JSON.stringify(changes[0]?.after)).not.toContain(SIGNER.name);
  });
});

describe("imagen de la firma", () => {
  it("acepta un PNG real y rechaza lo demás", async () => {
    expect(validateSignaturePng(SIGNATURE)).toEqual({ width: 300, height: 100 });
    const corrupt = Buffer.from(SIGNATURE);
    corrupt[corrupt.length - 20] ^= 0xff;
    const invalid = [
      Buffer.alloc(0),
      Buffer.from("no soy una imagen, aunque me llame firma.png"),
      Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100)]), // JPEG
      SIGNATURE.subarray(0, SIGNATURE.length - 12), // sin IEND
      corrupt,
      makePng(5000, 100),
      makePng(10, 10),
      Buffer.concat([SIGNATURE, Buffer.alloc(210 * 1024)]),
    ];
    for (const bytes of invalid) expect(() => validateSignaturePng(bytes)).toThrow(UserError);
    await expect(saveCertificateSigner(db, staff(), SIGNER, Buffer.from("texto"))).rejects.toThrow(UserError);
    expect(await rows(`select id from certificate_signers`)).toEqual([]);
  });

  it("firmantes y certificados no se editan ni se borran", async () => {
    await withSigner();
    await expect(sql.exec(`update certificate_signers set name = 'X'`)).rejects.toThrow(/inmutable/);
    await expect(sql.exec(`delete from certificate_signers`)).rejects.toThrow(/inmutable/);
    await pay(TOTAL, "KP-1");
    await issueStaffCertificate(db, staff(), L1, TODAY);
    await expect(sql.exec(`update peace_certificates set valid_until = '2030-01-01'`)).rejects.toThrow(/inmutable/);
    await expect(sql.exec(`delete from peace_certificates`)).rejects.toThrow(/inmutable/);
  });
});

describe("PDF", () => {
  it("con el texto, la firma y la marca, y sin cédula, teléfono ni correo", async () => {
    await sql.exec(`update residents set document_last4 = '7319', phone = '+573001234567', email = 'laura@correo.test' where id = '${R1}'`);
    await withSigner();
    await pay(TOTAL, "KP-1");
    const certificate = await issueStaffCertificate(db, staff(), L1, TODAY);
    const document = await staffCertificateForDownload(db, staff(), certificate.id, TODAY);
    const pdf = await renderCertificatePdf(document, brand);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");

    const { text } = await extractText(await getDocumentProxy(new Uint8Array(pdf)), { mergePages: true });
    const flat = text.replace(/\s+/g, " ");
    expect(certificateText(document, brand)).toBe(
      `${brand.legalName} hace constar que, a 18 de diciembre de 2026, el lote 12 de la manzana 4 del proyecto Proyecto A, a nombre de Laura Gómez, se encuentra a paz y salvo por concepto de cuotas de administración ordinarias y extraordinarias, multas e intereses de mora. Este certificado es válido hasta el 31 de diciembre de 2026.`,
    );
    for (const part of ["PAZ Y SALVO", "No. 1", brand.legalName, brand.nit, "Proyecto A", "Laura Gómez", SIGNER.name, SIGNER.title, "31 de diciembre de 2026"]) {
      expect(flat).toContain(part);
    }
    for (const secret of ["7319", "3001234567", "laura@correo.test", "a".repeat(64)]) expect(flat).not.toContain(secret);
  });
});
