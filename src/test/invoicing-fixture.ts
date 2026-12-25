import { generateKeyPairSync } from "node:crypto";

import { eq } from "drizzle-orm";
import forge from "node-forge";
import { expect } from "vitest";

import type { InvoiceIssuer } from "@/config/fiscal";
import { paymentIntents } from "@/db/schema";
import { toBogotaDay } from "@/lib/dates";
import type { Db } from "@/server/auth/types";
import { PII_KEY_VERSION, type PiiKeyring, sealResidentDocument } from "@/server/crypto/pii";
import { type DianConfig, loadDianConfig } from "@/server/invoicing/dian-env";
import { processInvoiceRequest } from "@/server/invoicing/requests";
import { createPaymentIntent } from "@/server/payments/intents";
import { handleWompiWebhook } from "@/server/payments/webhook";

import type { TestSql } from "./mariadb";
import { ADMIN, L1, NOW, P1, R1, residentSession, TODAY, TOTAL } from "./payments-fixture";
import { EVENTS_SECRET, signedWompiEvent, wompiTransaction } from "./wompi-webhook";

/** Resolución de prueba de P1 (sobre el escenario de `payments-fixture`). */
export const RANGE = "60000000-0000-4000-8000-000000000001";

export async function insertRange(
  sql: TestSql,
  over: Partial<{
    id: string;
    projectId: string;
    resolution: string;
    prefix: string;
    from: number;
    to: number;
    next: number;
    validFrom: string;
    validTo: string;
  }> = {},
): Promise<void> {
  const r = {
    id: RANGE,
    projectId: P1,
    resolution: "18760000001",
    prefix: "KP",
    from: 1,
    to: 1000,
    validFrom: "2026-01-01",
    validTo: "2027-12-31",
    ...over,
  };
  await sql.query(
    `insert into invoice_numbering_ranges
       (id, project_id, resolution_number, resolution_date, prefix, range_from, range_to, valid_from, valid_to, next_number, created_by)
     values (?, ?, ?, '2026-01-01', ?, ?, ?, ?, ?, ?, ?)`,
    [r.id, r.projectId, r.resolution, r.prefix, r.from, r.to, r.validFrom, r.validTo, over.next ?? r.from, ADMIN],
  );
}

/** Tarifa del IVA de P1: 19 % desde 2026. */
export async function insertVatRate(sql: TestSql, ratePct = "19.00", validFrom = "2026-01-01", projectId = P1): Promise<void> {
  await sql.query(`insert into vat_rates (id, project_id, valid_from, rate_pct, created_by) values (uuid(), ?, ?, ?, ?)`, [
    projectId,
    validFrom,
    ratePct,
    ADMIN,
  ]);
}

/** Datos fiscales FICTICIOS, solo para pruebas (no son los del cliente). */
export const TEST_ISSUER: InvoiceIssuer = {
  legalName: "EMPRESA DE PRUEBA S.A.S.",
  tradeName: "EMPRESA DE PRUEBA",
  nit: "900123456-8",
  personType: "1",
  responsibilities: ["O-13", "O-15"],
  taxScheme: { id: "01", name: "IVA" },
  address: {
    line: "Calle 1 # 2-3",
    municipalityCode: "11001",
    municipalityName: "Bogotá, D.C.",
    departmentCode: "11",
    departmentName: "Bogotá",
    postalCode: "110111",
    countryCode: "CO",
    countryName: "Colombia",
  },
  creditNotePrefix: "NC",
  email: "facturacion@example.com",
};

/** Una multa de L1 (P1), cargada con `created_at` = `createdAt`. */
export async function insertFine(
  sql: TestSql,
  over: { id: string; period: string; amount?: number; createdAt?: string },
): Promise<void> {
  await sql.query(
    `insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, reason, created_by, created_at)
     values (?, ?, ?, ?, 'fine', ?, 'Acta 3 de 2026', 'Multa de prueba', ?, ?)`,
    [over.id, P1, L1, over.period, over.amount ?? 119_000, ADMIN, over.createdAt ?? "2026-12-10 15:00:00.000"],
  );
}

/**
 * Laura paga por Wompi (PSE) todo lo que debe el día `today` (pago aprobado a la
 * hora `paidAt`). El valor es el del intento: el "total a pagar hoy".
 */
export async function payLotTotal(
  db: Db,
  { today, paidAt, reference }: { today: string; paidAt: Date; reference: string },
): Promise<number> {
  await createPaymentIntent(db, residentSession(), { mode: "total" }, { today, now: paidAt, newReference: () => reference });
  const [intent] = await db.select({ amount: paymentIntents.amount }).from(paymentIntents).where(eq(paymentIntents.reference, reference));
  if (!intent) throw new Error("No se creó el intento de pago.");
  const tx = wompiTransaction({
    id: `tx-${reference}`,
    reference,
    amountInCents: intent.amount * 100,
    createdAt: paidAt,
    finalizedAt: paidAt,
  });
  const body = signedWompiEvent({ ...tx, status: "APPROVED" }, { timestamp: Math.floor(paidAt.getTime() / 1000) });
  const status = await handleWompiWebhook(db, body, null, {
    eventsSecret: EVENTS_SECRET,
    environment: "sandbox",
    getTransaction: async (id: string) => (id === tx.id ? tx : null),
  });
  expect(status).toBe(200);
  return intent.amount;
}

/** Laura paga todo lo que debe el 18/12/2026, con mora (`TOTAL`): intereses de oct, nov y dic. */
export async function payWithLateInterest(db: Db): Promise<void> {
  expect(await payLotTotal(db, { today: TODAY, paidAt: NOW, reference: "KP-1" })).toBe(TOTAL);
}

/** Id del pago de un intento (por su referencia). */
export async function paymentIdOf(sql: TestSql, reference: string): Promise<string> {
  const { rows } = await sql.query<{ id: string }>(
    "select p.id from payments p join payment_intents i on i.id = p.intent_id where i.reference = ?",
    [reference],
  );
  if (!rows[0]) throw new Error(`No hay pago para ${reference}.`);
  return rows[0].id;
}

/** Id de la solicitud de factura de un pago. */
export async function invoiceRequestIdOf(sql: TestSql, paymentId: string): Promise<string> {
  const { rows } = await sql.query<{ id: string }>("select id from invoice_requests where payment_id = ?", [paymentId]);
  if (!rows[0]) throw new Error("El pago no dejó solicitud de factura.");
  return rows[0].id;
}

/**
 * Laura paga con mora el 18/12 (`TOTAL`) y se crea la factura del pago (borrador),
 * con el emisor y la llave PII de prueba. Devuelve el id de la factura.
 */
export async function invoiceLatePayment(db: Db, sql: TestSql, now = NOW): Promise<string> {
  await payWithLateInterest(db);
  const requestId = await invoiceRequestIdOf(sql, await paymentIdOf(sql, "KP-1"));
  const { invoiceId } = await processInvoiceRequest(db, requestId, { issuer: TEST_ISSUER, piiKeyring: TEST_PII_KEYRING, now });
  return invoiceId;
}

// ---------------------------------------------------------------------------
// Cédula cifrada, fecha de emisión y certificado de firma de PRUEBA

/** Llave PII de PRUEBA (nunca la real): 32 bytes fijos. */
export const TEST_PII_KEYRING: PiiKeyring = new Map([[PII_KEY_VERSION, Buffer.alloc(32, 7)]]);

/** Cédula FICTICIA de Laura (R1). */
export const LAURA_DOCUMENT = "1020304050";

/** Guarda la cédula cifrada de un residente, como al importarlo. */
export async function storeResidentDocument(
  sql: TestSql,
  cedula = LAURA_DOCUMENT,
  residentId = R1,
  projectId = P1,
  keyring = TEST_PII_KEYRING,
): Promise<void> {
  await sql.query("update residents set document_encrypted = ? where project_id = ? and id = ?", [
    sealResidentDocument({ projectId, residentId }, cedula, keyring),
    projectId,
    residentId,
  ]);
}

/** Fija la fecha de emisión como al firmar (la base solo deja pasarla de vacía a un valor, una vez). */
export async function fixIssue(sql: TestSql, invoiceId: string, at: Date): Promise<void> {
  const day = toBogotaDay(at);
  await sql.query(
    "update invoices set issue_date = ?, issued_at = ? where id = ?",
    [day, at.toISOString().slice(0, 23).replace("T", " "), invoiceId],
  );
}

/** Configuración DIAN FICTICIA de habilitación (valores de prueba, no del cliente). */
export const TEST_DIAN_ENV = {
  DIAN_ENVIRONMENT: "habilitacion",
  DIAN_SOFTWARE_ID: "56f2ae4e-9812-4fad-9255-08fcfcd5ccb0",
  DIAN_SOFTWARE_PIN: "12345",
  DIAN_TEST_TECHNICAL_KEY: "fc8eac422eba16e22ffd8c6f94b3f40a6e38162c",
} as const;

type TestKey = { privateKey: forge.pki.rsa.PrivateKey; publicKey: forge.pki.rsa.PublicKey };

/** Llaves RSA generadas con Node (rápido) y pasadas a forge para armar los certificados. */
function rsaKey(): TestKey {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  return { privateKey: forge.pki.privateKeyFromPem(privateKey), publicKey: forge.pki.publicKeyFromPem(publicKey) };
}

function certificate(
  subject: string,
  key: TestKey,
  issuer: { name: string; key: TestKey } | null,
  serial: string,
  validity: { notBefore: Date; notAfter: Date },
  ca: boolean,
): forge.pki.Certificate {
  const cert = forge.pki.createCertificate();
  cert.publicKey = key.publicKey;
  cert.serialNumber = serial;
  cert.validity.notBefore = validity.notBefore;
  cert.validity.notAfter = validity.notAfter;
  const name = (cn: string) => [
    { shortName: "C", value: "CO" },
    { shortName: "O", value: "CA DE PRUEBA KOPRO" },
    { shortName: "CN", value: cn },
  ];
  cert.setSubject(name(subject));
  cert.setIssuer(name(issuer?.name ?? subject));
  cert.setExtensions(
    ca
      ? [{ name: "basicConstraints", cA: true }, { name: "keyUsage", keyCertSign: true, cRLSign: true }]
      : [{ name: "keyUsage", digitalSignature: true, nonRepudiation: true }],
  );
  cert.sign((issuer?.key ?? key).privateKey, forge.md.sha256.create());
  return cert;
}

export type TestCertificate = { p12Base64: string; password: string; signerPem: string; chainPem: string[] };

/**
 * Certificado de firma de PRUEBA generado en la propia prueba (nunca el real):
 * raíz → CA subordinada → firmante, en un .p12 con contraseña.
 */
export function testSigningCertificate(
  validity = { notBefore: new Date("2026-01-01T00:00:00Z"), notAfter: new Date("2028-01-01T00:00:00Z") },
): TestCertificate {
  const rootKey = rsaKey();
  const subKey = rsaKey();
  const signerKey = rsaKey();
  const root = certificate("RAIZ DE PRUEBA", rootKey, null, "01", validity, true);
  const sub = certificate("SUBORDINADA DE PRUEBA", subKey, { name: "RAIZ DE PRUEBA", key: rootKey }, "02", validity, true);
  const signer = certificate("FIRMANTE DE PRUEBA", signerKey, { name: "SUBORDINADA DE PRUEBA", key: subKey }, "0a1b2c", validity, false);
  const password = "contraseña-de-prueba";
  const p12 = forge.pkcs12.toPkcs12Asn1(signerKey.privateKey, [signer, sub, root], password, { algorithm: "aes256" });
  return {
    p12Base64: Buffer.from(forge.asn1.toDer(p12).getBytes(), "binary").toString("base64"),
    password,
    signerPem: forge.pki.certificateToPem(signer),
    chainPem: [signer, sub, root].map((c) => forge.pki.certificateToPem(c)),
  };
}

export function testDianConfigWithCertificate(cert: TestCertificate): DianConfig {
  return loadDianConfig({ ...TEST_DIAN_ENV, DIAN_CERT_P12_BASE64: cert.p12Base64, DIAN_CERT_PASSWORD: cert.password });
}
