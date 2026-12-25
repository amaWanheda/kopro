import { createHash } from "node:crypto";
import { inspect } from "node:util";

import { type Document, DOMParser, type Element } from "@xmldom/xmldom";
import { SignedXml } from "xml-crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  insertRange,
  insertVatRate,
  invoiceLatePayment,
  LAURA_DOCUMENT,
  storeResidentDocument,
  TEST_DIAN_ENV,
  TEST_PII_KEYRING,
  testDianConfigWithCertificate,
  testSigningCertificate,
  type TestCertificate,
} from "@/test/invoicing-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { ADMIN, L1, NOW, P1, P2, R1, seedPaymentsFixture, TOTAL } from "@/test/payments-fixture";
import { hasXmllint, validateAgainstXsd } from "@/test/ubl-xsd";

import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";

import { type DianConfig, loadDianConfig } from "./dian-env";
import { InvoicingError } from "./errors";
import { signInvoice, type SignInvoiceOptions, signingDates } from "./signing";
import { NS } from "./ubl/codes";
import { computeCufe } from "./ubl/cufe";
import { DIAN_SIGNATURE_POLICY, loadSigningCredentials, XMLDSIG, xadesSigningTime } from "./ubl/xades";

const shared = sharedTestDb();
let sql: TestSql;
let db: Db;
const rows = async <T = Record<string, unknown>>(statement: string, params: unknown[] = []) =>
  (await sql.query<T>(statement, params)).rows;
const count = async (table: string, where = "1") =>
  Number((await rows<{ n: number }>(`select count(*) as n from ${table} where ${where}`))[0]?.n);

const staff: ProjectSession = { authUserId: ADMIN, userName: "Ana", role: "admin", projectId: P1, projectName: "Proyecto A" };

/** Certificado de PRUEBA generado aquí, una vez por archivo (nunca el real). */
let cert: TestCertificate;
let config: DianConfig;
let options: SignInvoiceOptions;

/** 19/12/2026 a las 8:00 en Colombia: el día después del pago. */
const SIGN_AT = new Date("2026-12-19T13:00:00.000Z");

beforeAll(() => {
  cert = testSigningCertificate();
  config = testDianConfigWithCertificate(cert);
  options = { config, piiKeyring: TEST_PII_KEYRING, now: SIGN_AT };
});

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  await insertVatRate(sql);
  await insertRange(sql, { prefix: "SETP", from: 990_000_000, to: 995_000_000, validFrom: "2019-01-19", validTo: "2030-01-19" });
  await storeResidentDocument(sql);
});

async function draft(): Promise<string> {
  return invoiceLatePayment(db, sql);
}

async function signedXml(invoiceId: string): Promise<string> {
  const [document] = await rows<{ content: string }>(
    "select content from invoice_documents where invoice_id = ? and kind = 'signed_xml'",
    [invoiceId],
  );
  if (!document) throw new Error("Falta el XML firmado.");
  return document.content;
}

function parse(xml: string): Document {
  return new DOMParser({
    onError: (level, message) => {
      throw new Error(`XML mal formado (${level}): ${message}`);
    },
  }).parseFromString(xml, "text/xml");
}

const byTag = (node: Document | Element, ns: string, local: string): Element[] =>
  Array.from(node.getElementsByTagNameNS(ns, local));
const one = (node: Document | Element, ns: string, local: string): Element => {
  const [found] = byTag(node, ns, local);
  if (!found) throw new Error(`Falta ${local}.`);
  return found;
};

/** Verificación criptográfica independiente del firmador: referencias y valor de la firma con el certificado. */
function verifySignature(xml: string, publicCert = cert.signerPem): boolean {
  const verifier = new SignedXml({ publicCert, getCertFromKeyInfo: () => null });
  verifier.loadSignature(one(parse(xml), NS.ds, "Signature").toString());
  try {
    return verifier.checkSignature(xml);
  } catch {
    return false;
  }
}

describe("signInvoice", () => {
  it("fija la emisión, firma, guarda el CUFE y el XML firmado, y lo registra en audit_log", async () => {
    const invoiceId = await draft();
    const result = await signInvoice(db, staff, invoiceId, options);
    expect(result).toEqual({ invoiceId, cufe: expect.stringMatching(/^[0-9a-f]{96}$/), issuedAt: SIGN_AT, signed: true });

    expect(
      await rows(
        `select dian_status, cufe, date_format(issue_date, '%Y-%m-%d') as issue, issued_at from invoices`,
      ),
    ).toEqual([{ dian_status: "signed", cufe: result.cufe, issue: "2026-12-19", issued_at: SIGN_AT }]);

    const [document] = await rows<{ kind: string; sha256: string; content: string; project_id: string }>(
      "select kind, sha256, content, project_id from invoice_documents",
    );
    expect(document).toMatchObject({ kind: "signed_xml", project_id: P1 });
    expect(document?.sha256).toBe(createHash("sha256").update(document?.content ?? "", "utf8").digest("hex"));

    const audits = await rows<{ action: string; actor_type: string; after: unknown }>(
      "select action, actor_type, `after` from audit_log where entity_type in ('invoice', 'resident') and action <> 'invoice.drafted' order by id",
    );
    // La cédula se descifra al crear la factura del pago (para validarla) y al firmar.
    expect(audits.map((a) => [a.action, a.actor_type]).sort()).toEqual([
      ["invoice.signed", "user"],
      ["resident.document_decrypted", "system"],
      ["resident.document_decrypted", "system"],
    ]);
    // Ni la cédula ni el XML firmado en audit_log: solo su hash.
    expect(await count("audit_log", `concat_ws('|', \`before\`, \`after\`) like '%${LAURA_DOCUMENT}%'`)).toBe(0);
    expect(await count("audit_log", `\`after\` like '%${document?.sha256}%'`)).toBe(1);
  });

  it("es idempotente: una factura firmada no se vuelve a firmar", async () => {
    const invoiceId = await draft();
    const first = await signInvoice(db, staff, invoiceId, options);
    const again = await signInvoice(db, staff, invoiceId, { ...options, now: new Date("2026-12-02T13:00:00.000Z") });
    expect(again).toEqual({ ...first, signed: false });
    expect(await count("invoice_documents")).toBe(1);
    expect(await count("audit_log", "action = 'invoice.signed'")).toBe(1);
  });

  it("dos firmas simultáneas de la misma factura dejan un solo XML firmado", async () => {
    const invoiceId = await draft();
    const lock = await sql.hold(`select id from invoices where id = '${invoiceId}' for update`);
    const running = Promise.all([signInvoice(db, staff, invoiceId, options), signInvoice(db, staff, invoiceId, options)]);
    try {
      await lock.waitForWaiters(2);
    } finally {
      await lock.release();
    }
    const results = await running;
    expect(results.map((r) => r.signed).sort()).toEqual([false, true]);
    expect(results[0]?.cufe).toBe(results[1]?.cufe);
    expect(await count("invoice_documents")).toBe(1);
    // La base también lo impide.
    await expect(
      sql.exec(
        `insert into invoice_documents (id, project_id, invoice_id, kind, content, sha256)
         values (uuid(), '${P1}', '${invoiceId}', 'signed_xml', 'x', sha2('x', 256))`,
      ),
    ).rejects.toThrow(/invoice_documents_signed_unique/);
  });

  it("invoice_documents es de solo inserción y comprueba el hash del contenido", async () => {
    const invoiceId = await draft();
    await signInvoice(db, staff, invoiceId, options);
    await expect(sql.exec("update invoice_documents set content = 'x'")).rejects.toThrow(/inmutable/);
    await expect(sql.exec("delete from invoice_documents")).rejects.toThrow(/inmutable/);
    await expect(
      sql.exec(
        `insert into invoice_documents (id, project_id, invoice_id, kind, content, sha256)
         values (uuid(), '${P1}', '${invoiceId}', 'application_response', 'x', '${"0".repeat(64)}')`,
      ),
    ).rejects.toThrow(/invoice_documents_sha256/);
  });

  it("solo firma facturas del proyecto de la sesión y con rol de escritura", async () => {
    const invoiceId = await draft();
    await expect(signInvoice(db, { ...staff, projectId: P2 }, invoiceId, options)).rejects.toThrow(
      "La factura no existe en este proyecto.",
    );
    await expect(signInvoice(db, { ...staff, role: "contador" }, invoiceId, options)).rejects.toThrow();
    expect(await count("invoices", "dian_status = 'draft'")).toBe(1);
  });
});

describe("signInvoice: firma XAdES-EPES (anexo 10)", () => {
  it("la firma se verifica criptográficamente y cualquier cambio la invalida", async () => {
    const invoiceId = await draft();
    await signInvoice(db, staff, invoiceId, options);
    const xml = await signedXml(invoiceId);
    expect(verifySignature(xml)).toBe(true);

    expect(verifySignature(xml.replace(`<cbc:PayableAmount currencyID="COP">${TOTAL}.00<`, '<cbc:PayableAmount currencyID="COP">1.00<'))).toBe(false);
    expect(verifySignature(xml.replace("<xades:ClaimedRole>supplier<", "<xades:ClaimedRole>third party<"))).toBe(false);
    // Con otro certificado, no.
    expect(verifySignature(xml, cert.chainPem[2])).toBe(false);
  });

  it("tiene la estructura del anexo: ubicación, tres referencias, cadena y política de la DIAN", async () => {
    const invoiceId = await draft();
    await signInvoice(db, staff, invoiceId, options);
    const doc = parse(await signedXml(invoiceId));

    // Una sola firma, en el segundo UBLExtension (DC01).
    const extensions = byTag(doc, NS.ext, "UBLExtension");
    expect(extensions).toHaveLength(2);
    const signatures = byTag(doc, NS.ds, "Signature");
    expect(signatures).toHaveLength(1);
    const signature = signatures[0] as Element;
    expect(signature.parentNode?.parentNode).toBe(extensions[1]);
    const signatureId = signature.getAttribute("Id") ?? "";

    expect(one(signature, NS.ds, "CanonicalizationMethod").getAttribute("Algorithm")).toBe(XMLDSIG.c14n);
    expect(one(signature, NS.ds, "SignatureMethod").getAttribute("Algorithm")).toBe(XMLDSIG.rsaSha256);
    const references = byTag(one(signature, NS.ds, "SignedInfo"), NS.ds, "Reference");
    expect(references.map((r) => [r.getAttribute("URI"), r.getAttribute("Type") || null])).toEqual([
      ["", null],
      [`#${signatureId}-keyinfo`, null],
      [`#${signatureId}-signedprops`, "http://uri.etsi.org/01903#SignedProperties"],
    ]);
    expect(byTag(references[0] as Element, NS.ds, "Transform").map((t) => t.getAttribute("Algorithm"))).toEqual([XMLDSIG.enveloped]);
    for (const reference of references) {
      expect(one(reference, NS.ds, "DigestMethod").getAttribute("Algorithm")).toBe(XMLDSIG.sha256);
    }
    expect(one(signature, NS.ds, "KeyInfo").getAttribute("Id")).toBe(`${signatureId}-keyinfo`);

    // Cadena completa en KeyInfo y en SigningCertificate (DC25-DC46): firmante, subordinada y raíz.
    const chain = loadSigningCredentials(cert.p12Base64, cert.password).chain;
    expect(chain.map((c) => c.issuerName)).toEqual([
      "C=CO,O=CA DE PRUEBA KOPRO,CN=SUBORDINADA DE PRUEBA",
      "C=CO,O=CA DE PRUEBA KOPRO,CN=RAIZ DE PRUEBA",
      "C=CO,O=CA DE PRUEBA KOPRO,CN=RAIZ DE PRUEBA",
    ]);
    expect(byTag(signature, NS.ds, "X509Certificate").map((c) => c.textContent)).toEqual(chain.map((c) => c.base64));
    const certs = byTag(signature, NS.xades, "Cert");
    expect(
      certs.map((c) => ({
        digest: one(c, NS.ds, "DigestValue").textContent,
        issuer: one(c, NS.ds, "X509IssuerName").textContent,
        serial: one(c, NS.ds, "X509SerialNumber").textContent,
      })),
    ).toEqual(chain.map((c) => ({ digest: c.digest, issuer: c.issuerName, serial: c.serialNumber })));
    expect(chain[0]?.serialNumber).toBe(String(0x0a1b2c));

    const properties = one(signature, NS.xades, "QualifyingProperties");
    expect(properties.getAttribute("Target")).toBe(`#${signatureId}`);
    expect(one(properties, NS.xades, "SigningTime").textContent).toBe("2026-12-19T08:00:00.000-05:00");
    expect(one(properties, NS.xades, "Identifier").textContent).toBe(DIAN_SIGNATURE_POLICY.identifier);
    expect(one(one(properties, NS.xades, "SigPolicyHash"), NS.ds, "DigestValue").textContent).toBe(
      "dMoMvtcG5aIzgYo0tIsSQeVJBDnUnfSOfBpxXrmor0Y=",
    );
    expect(one(properties, NS.xades, "ClaimedRole").textContent).toBe("supplier");
  });

  it.skipIf(!hasXmllint)("el XML firmado sigue validando contra los XSD oficiales de la DIAN", async () => {
    const invoiceId = await draft();
    await signInvoice(db, staff, invoiceId, options);
    validateAgainstXsd(await signedXml(invoiceId));
  });

  it("el CUFE y el XML usan la fecha y la hora de la firma (FAD09e); vence ese mismo día", async () => {
    const invoiceId = await draft();
    // 20/12/2026 a las 10:00 en Colombia, dos días después del pago.
    const later = new Date("2026-12-20T15:00:00.000Z");
    const { cufe } = await signInvoice(db, staff, invoiceId, { ...options, now: later });
    const doc = parse(await signedXml(invoiceId));
    const text = (ns: string, local: string) => one(doc, ns, local).textContent ?? "";
    expect(text(NS.cbc, "IssueDate")).toBe("2026-12-20");
    expect(text(NS.cbc, "IssueTime")).toBe("10:00:00-05:00");
    expect(text(NS.cbc, "DueDate")).toBe("2026-12-20");
    expect(text(NS.cbc, "PaymentDueDate")).toBe("2026-12-20");
    expect(text(NS.xades, "SigningTime")).toBe(xadesSigningTime(later));
    expect(text(NS.cbc, "UUID")).toBe(cufe);

    const [totals] = await rows<{ subtotal: number; vat: number; total: number }>("select subtotal, vat, total from invoices");
    const cufeOn = (issueDate: string, issueTime: string) =>
      computeCufe({
        number: "SETP990000000",
        issueDate,
        issueTime,
        lineExtension: totals?.subtotal ?? 0,
        vat: totals?.vat ?? 0,
        inc: 0,
        ica: 0,
        payable: totals?.total ?? 0,
        issuerNit: "902122046",
        customerId: LAURA_DOCUMENT,
        technicalKey: loadDianConfig(TEST_DIAN_ENV).technicalKey,
        ambient: "2",
      });
    expect(totals?.total).toBe(TOTAL);
    expect(cufe).toBe(cufeOn("2026-12-20", "10:00:00-05:00"));
    expect(cufe).not.toBe(cufeOn("2026-12-18", "10:00:00-05:00"));
    expect(await rows("select date_format(issue_date, '%Y-%m-%d') as issue from invoices")).toEqual([{ issue: "2026-12-20" }]);
  });
});

describe("signInvoice: fallos", () => {
  const failure = async (invoiceId: string, opts: SignInvoiceOptions) =>
    signInvoice(db, staff, invoiceId, { ...options, ...opts }).catch((e: unknown) => e);

  it("sin la cédula del residente no firma: error tipado, todo se deshace y una alerta para la administración", async () => {
    const invoiceId = await draft();
    await sql.query("update residents set document_encrypted = null where id = ?", [R1]);
    for (let attempt = 0; attempt < 2; attempt++) {
      const error = await failure(invoiceId, {});
      expect(error).toBeInstanceOf(InvoicingError);
      expect((error as InvoicingError).code).toBe("customer_document_missing");
    }
    expect(await rows("select dian_status, cufe, issue_date, issued_at from invoices")).toEqual([
      { dian_status: "draft", cufe: null, issue_date: null, issued_at: null },
    ]);
    expect(await count("invoice_documents")).toBe(0);
    // Una sola alerta abierta por factura y motivo, sin datos personales.
    const alerts = await rows<{ kind: string; lot_id: string; reason: string }>("select kind, lot_id, reason from payment_alerts");
    expect(alerts).toEqual([{ kind: "invoice_failed", lot_id: L1, reason: expect.stringMatching(/^Factura SETP990000000: Falta la cédula del residente/) }]);

    // Al guardarla (p. ej. en su próximo ingreso), se firma.
    await storeResidentDocument(sql);
    expect((await signInvoice(db, staff, invoiceId, options)).signed).toBe(true);
  });

  it("sin certificado, con la contraseña errada o vencido no firma y no expone secretos", async () => {
    const invoiceId = await draft();
    const noCert = loadDianConfig(TEST_DIAN_ENV);
    const wrongPassword = loadDianConfig({ ...TEST_DIAN_ENV, DIAN_CERT_P12_BASE64: cert.p12Base64, DIAN_CERT_PASSWORD: "otra" });
    const expired = testDianConfigWithCertificate(
      testSigningCertificate({ notBefore: new Date("2024-01-01T00:00:00Z"), notAfter: new Date("2025-01-01T00:00:00Z") }),
    );
    const cases: [DianConfig, string][] = [
      [noCert, "dian_config_incomplete"],
      [wrongPassword, "certificate_invalid"],
      [expired, "certificate_invalid"],
    ];
    for (const [cfg, code] of cases) {
      const error = await failure(invoiceId, { config: cfg });
      expect(error).toBeInstanceOf(InvoicingError);
      expect((error as InvoicingError).code).toBe(code);
      expect((error as Error).message).not.toContain(cert.password);
      expect((error as Error).message).not.toContain(cert.p12Base64.slice(0, 40));
    }
    expect(await count("invoices", "dian_status = 'draft' and issued_at is null")).toBe(1);
    expect(await count("payment_alerts", "kind = 'invoice_failed'")).toBe(2);
  });

  it("las credenciales no muestran la llave privada al serializarlas ni al inspeccionarlas", () => {
    const credentials = loadSigningCredentials(cert.p12Base64, cert.password);
    const shown = [JSON.stringify(credentials), String(credentials), inspect(credentials, { depth: 5, showHidden: true })];
    for (const value of shown) expect(value).not.toMatch(/PRIVATE KEY/);
  });
});

describe("signingDates", () => {
  it("se emite el día de la firma en Colombia y vence ese mismo día (contado)", () => {
    expect(signingDates(new Date("2026-12-03T20:00:00.000Z"))).toEqual({ issueDate: "2026-12-03", dueDate: "2026-12-03" });
    // 23:59 del 5 en Colombia: aún es el 5.
    expect(signingDates(new Date("2026-12-06T04:59:00.000Z"))).toEqual({ issueDate: "2026-12-05", dueDate: "2026-12-05" });
    expect(signingDates(NOW)).toEqual({ issueDate: "2026-12-18", dueDate: "2026-12-18" });
  });
});
