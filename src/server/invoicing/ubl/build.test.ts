import { type Document, DOMParser, type Element } from "@xmldom/xmldom";
import Decimal from "decimal.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  fixIssue,
  insertRange,
  insertVatRate,
  invoiceLatePayment,
  LAURA_DOCUMENT,
  storeResidentDocument,
  TEST_DIAN_ENV,
  TEST_ISSUER,
  TEST_PII_KEYRING,
} from "@/test/invoicing-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { NOW, P1, P2, R1, seedPaymentsFixture, TOTAL } from "@/test/payments-fixture";
import { hasXmllint, validateAgainstXsd } from "@/test/ubl-xsd";

import type { Db } from "../../auth/types";
import { loadDianConfig } from "../dian-env";
import { InvoicingError } from "../errors";

import { buildInvoiceXml, type BuildInvoiceXmlOptions } from "./build";
import { NS } from "./codes";
import { computeCufe } from "./cufe";

const shared = sharedTestDb();
let sql: TestSql;
let db: Db;

const config = loadDianConfig(TEST_DIAN_ENV);

/** 19/12/2026 a las 8:00 en Colombia: el día después del pago, al firmar. */
const SIGN_AT = new Date("2026-12-19T13:00:00.000Z");
const options: BuildInvoiceXmlOptions = { config, piiKeyring: TEST_PII_KEYRING };

/** La resolución de pruebas de la DIAN (la misma de la semilla de desarrollo). */
const insertTestSetRange = () =>
  insertRange(sql, { prefix: "SETP", from: 990_000_000, to: 995_000_000, validFrom: "2019-01-19", validTo: "2030-01-19" });

/**
 * Factura del pago con mora de Laura (18/12/2026, `TOTAL`): intereses de octubre,
 * noviembre y diciembre y las tres cuotas. Emisión fijada (como al firmar) el `issuedAt`.
 */
async function paymentInvoice(issuedAt: Date | null = SIGN_AT): Promise<string> {
  const invoiceId = await invoiceLatePayment(db, sql);
  if (issuedAt) await fixIssue(sql, invoiceId, issuedAt);
  return invoiceId;
}

function parse(xml: string): Document {
  return new DOMParser({
    onError: (level, message) => {
      throw new Error(`XML mal formado (${level}): ${message}`);
    },
  }).parseFromString(xml, "text/xml");
}

/** Hijos directos con ese nombre (`cbc:TaxAmount`). */
const children = (node: Element, qname: string): Element[] =>
  Array.from(node.childNodes).filter((c): c is Element => c.nodeType === 1 && (c as Element).tagName === qname);
const child = (node: Element, qname: string): Element => {
  const [found] = children(node, qname);
  if (!found) throw new Error(`Falta ${qname} en ${node.tagName}.`);
  return found;
};
const text = (node: Element, path: string): string =>
  path.split("/").reduce((acc, qname) => child(acc, qname), node).textContent ?? "";
const pesos = (value: string) => {
  expect(value).toMatch(/^\d+\.00$/);
  return Number(value.slice(0, -3));
};

/** Comprueba la aritmética del XML como la DIAN: líneas, IVA (±2,00) y totales. */
function checkTotals(doc: Document, expected: { subtotal: number; vat: number; total: number }): void {
  const root = doc.documentElement as Element;
  const lines = children(root, "cac:InvoiceLine");
  expect(Number(text(root, "cbc:LineCountNumeric"))).toBe(lines.length);
  let bases = 0;
  let vats = 0;
  for (const line of lines) {
    const base = pesos(text(line, "cbc:LineExtensionAmount"));
    const subtotal = child(child(line, "cac:TaxTotal"), "cac:TaxSubtotal");
    expect(pesos(text(subtotal, "cbc:TaxableAmount"))).toBe(base);
    const vat = pesos(text(subtotal, "cbc:TaxAmount"));
    expect(pesos(text(line, "cac:TaxTotal/cbc:TaxAmount"))).toBe(vat);
    const percent = text(subtotal, "cac:TaxCategory/cbc:Percent");
    expect(new Decimal(base).times(percent).dividedBy(100).minus(vat).abs().lessThanOrEqualTo(2)).toBe(true);
    expect(pesos(text(line, "cac:Price/cbc:PriceAmount"))).toBe(base);
    bases += base;
    vats += vat;
  }
  const taxTotal = child(root, "cac:TaxTotal");
  expect(pesos(text(taxTotal, "cbc:TaxAmount"))).toBe(vats);
  expect(children(taxTotal, "cac:TaxSubtotal").reduce((acc, s) => acc + pesos(text(s, "cbc:TaxAmount")), 0)).toBe(vats);
  const totals = child(root, "cac:LegalMonetaryTotal");
  expect({
    lineExtension: pesos(text(totals, "cbc:LineExtensionAmount")),
    taxExclusive: pesos(text(totals, "cbc:TaxExclusiveAmount")),
    taxInclusive: pesos(text(totals, "cbc:TaxInclusiveAmount")),
    payable: pesos(text(totals, "cbc:PayableAmount")),
  }).toEqual({
    lineExtension: expected.subtotal,
    taxExclusive: expected.subtotal,
    taxInclusive: expected.total,
    payable: expected.total,
  });
  expect(bases).toBe(expected.subtotal);
  expect(vats).toBe(expected.vat);
}

/** El CUFE del XML se recalcula desde sus propios campos (11.2). */
function checkCufe(doc: Document): void {
  const root = doc.documentElement as Element;
  const totals = child(root, "cac:LegalMonetaryTotal");
  const cufe = computeCufe({
    number: text(root, "cbc:ID"),
    issueDate: text(root, "cbc:IssueDate"),
    issueTime: text(root, "cbc:IssueTime"),
    lineExtension: pesos(text(totals, "cbc:LineExtensionAmount")),
    vat: pesos(text(root, "cac:TaxTotal/cbc:TaxAmount")),
    inc: 0,
    ica: 0,
    payable: pesos(text(totals, "cbc:PayableAmount")),
    issuerNit: text(root, "cac:AccountingSupplierParty/cac:Party/cac:PartyTaxScheme/cbc:CompanyID"),
    customerId: text(root, "cac:AccountingCustomerParty/cac:Party/cac:PartyTaxScheme/cbc:CompanyID"),
    technicalKey: config.technicalKey,
    ambient: "2",
  });
  expect(text(root, "cbc:UUID")).toBe(cufe);
}

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  await insertVatRate(sql);
  await insertTestSetRange();
  await storeResidentDocument(sql);
});

describe("buildInvoiceXml: factura de un pago", () => {
  it("lleva lo que imputó el pago, en su orden: mora y luego capital, desde la cuota más antigua (snapshot)", async () => {
    const invoiceId = await paymentInvoice();
    const { xml, cufe, qr } = await buildInvoiceXml(db, { projectId: P1 }, invoiceId, options);
    await expect(xml).toMatchFileSnapshot("./__snapshots__/payment-invoice.xml");
    expect(cufe).toMatch(/^[0-9a-f]{96}$/);
    expect(qr.split("\n")).toEqual([
      "NumFac: SETP990000000",
      "FecFac: 2026-12-19",
      "HorFac: 08:00:00-05:00",
      "NitFac: 902122046",
      `DocAdq: ${LAURA_DOCUMENT}`,
      "ValFac: 902706.00",
      "ValIva: 171514.00",
      "ValOtroIm: 0.00",
      "ValTolFac: 1074220.00",
      `CUFE: ${cufe}`,
      `https://catalogo-vpfe-hab.dian.gov.co/document/searchqr?documentkey=${cufe}`,
    ]);

    const doc = parse(xml);
    expect(doc.documentElement?.namespaceURI).toBe(NS.invoice);
    // 348.000 = 292.437 + 55.563; 16.600 = 13.950 + 2.650; 10.002 = 8.405 + 1.597; 3.618 = 3.040 + 578.
    checkTotals(doc, {
      subtotal: 3 * 292_437 + 13_950 + 8_405 + 3_040,
      vat: 3 * 55_563 + 2_650 + 1_597 + 578,
      total: TOTAL,
    });
    checkCufe(doc);
    const root = doc.documentElement as Element;
    expect(children(root, "cac:InvoiceLine").map((line) => text(line, "cac:Item/cbc:Description"))).toEqual([
      "Intereses de mora · Cuota ordinaria · periodo de origen: octubre de 2026",
      "Intereses de mora · Cuota ordinaria · periodo de origen: noviembre de 2026",
      "Intereses de mora · Cuota ordinaria · periodo de origen: diciembre de 2026",
      "Cuota ordinaria · periodo de origen: octubre de 2026",
      "Cuota ordinaria · periodo de origen: noviembre de 2026",
      "Cuota ordinaria · periodo de origen: diciembre de 2026",
    ]);
    expect(
      children(root, "cac:InvoiceLine").map((line) => text(line, "cac:Item/cac:StandardItemIdentification/cbc:ID")),
    ).toEqual(["KP-INT-MORA", "KP-INT-MORA", "KP-INT-MORA", "KP-CUOTA-ORD", "KP-CUOTA-ORD", "KP-CUOTA-ORD"]);
    expect(text(root, "cbc:ProfileExecutionID")).toBe("2");
    // Contado (1), PSE (47), y vence el mismo día de emisión. Sin periodo facturado.
    expect(text(root, "cac:PaymentMeans/cbc:ID")).toBe("1");
    expect(text(root, "cac:PaymentMeans/cbc:PaymentMeansCode")).toBe("47");
    expect(text(root, "cbc:DueDate")).toBe("2026-12-19");
    expect(text(root, "cac:PaymentMeans/cbc:PaymentDueDate")).toBe("2026-12-19");
    expect(children(root, "cac:InvoicePeriod")).toEqual([]);
  });

  it.skipIf(!hasXmllint)("valida contra los XSD oficiales de la DIAN", async () => {
    const { xml } = await buildInvoiceXml(db, { projectId: P1 }, await paymentInvoice(), options);
    validateAgainstXsd(xml);
  });

  it("con los datos opcionales del emisor añade el nombre comercial y el correo", async () => {
    const { xml } = await buildInvoiceXml(db, { projectId: P1 }, await paymentInvoice(), {
      ...options,
      issuer: TEST_ISSUER,
    });
    const party = child(child(parse(xml).documentElement as Element, "cac:AccountingSupplierParty"), "cac:Party");
    expect(text(party, "cac:PartyName/cbc:Name")).toBe("EMPRESA DE PRUEBA");
    expect(text(party, "cac:Contact/cbc:ElectronicMail")).toBe("facturacion@example.com");
    expect(text(party, "cac:PartyTaxScheme/cbc:TaxLevelCode")).toBe("O-13;O-15");
    if (hasXmllint) validateAgainstXsd(xml);
  });
});

describe("buildInvoiceXml: validaciones", () => {
  it("solo lee facturas del proyecto indicado", async () => {
    const invoiceId = await paymentInvoice();
    const error = await buildInvoiceXml(db, { projectId: P2 }, invoiceId, options).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InvoicingError);
    expect((error as Error).message).toBe("La factura no existe en este proyecto.");
  });

  it("descifra la cédula del adquiriente y deja el uso en audit_log, sin el valor", async () => {
    const invoiceId = await paymentInvoice();
    const { xml } = await buildInvoiceXml(db, { projectId: P1 }, invoiceId, options);
    const customer = child(child(parse(xml).documentElement as Element, "cac:AccountingCustomerParty"), "cac:Party");
    expect(text(customer, "cac:PartyTaxScheme/cbc:CompanyID")).toBe(LAURA_DOCUMENT);

    const { rows: audits } = await sql.query<{ actor_type: string; entity_id: string; after: unknown }>(
      "select actor_type, entity_id, `after` from audit_log where action = 'resident.document_decrypted'",
    );
    // Una al crear la factura del pago (para validarla) y otra al generar el XML.
    expect(audits).toHaveLength(2);
    expect(audits[1]).toMatchObject({ actor_type: "system", entity_id: R1 });
    const after = audits[1]?.after;
    expect(typeof after === "string" ? JSON.parse(after) : after).toEqual({ purpose: "invoice", invoiceId });
    const { rows: leaks } = await sql.query<{ n: number }>(
      "select count(*) as n from audit_log where concat_ws('|', `before`, `after`) like ?",
      [`%${LAURA_DOCUMENT}%`],
    );
    expect(Number(leaks[0]?.n)).toBe(0);
  });

  it("sin la cédula del adquiriente, o si no se puede leer, no hay XML", async () => {
    const invoiceId = await paymentInvoice();
    const code = (opts: BuildInvoiceXmlOptions = {}) =>
      buildInvoiceXml(db, { projectId: P1 }, invoiceId, { ...options, ...opts }).catch((e: unknown) =>
        e instanceof InvoicingError ? e.code : e,
      );
    expect(await code({ piiKeyring: new Map([[1, Buffer.alloc(32, 9)]]) })).toBe("customer_document_unreadable");
    expect(await code({ issuer: { ...TEST_ISSUER, nit: "" } })).toBe("issuer_incomplete");
    await storeResidentDocument(sql, "0102030");
    expect(await code()).toBe("customer_incomplete");
    await sql.query("update residents set document_encrypted = null where id = ?", [R1]);
    const error = await buildInvoiceXml(db, { projectId: P1 }, invoiceId, options).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InvoicingError);
    expect((error as InvoicingError).code).toBe("customer_document_missing");
    expect((error as Error).message).toMatch(/^Falta la cédula del residente/);
  });

  it("toma la fecha y la hora de emisión guardadas al firmar; sin ellas no hay XML", async () => {
    const draft = await paymentInvoice(null);
    const error = await buildInvoiceXml(db, { projectId: P1 }, draft, options).catch((e: unknown) => e);
    expect((error as InvoicingError).code).toBe("inconsistent_data");

    // 18/12 a las 10:00 en Colombia: vence ese mismo día.
    await fixIssue(sql, draft, NOW);
    const root = parse((await buildInvoiceXml(db, { projectId: P1 }, draft, options)).xml).documentElement as Element;
    expect({
      issue: text(root, "cbc:IssueDate"),
      time: text(root, "cbc:IssueTime"),
      due: text(root, "cbc:DueDate"),
      paymentDue: text(root, "cac:PaymentMeans/cbc:PaymentDueDate"),
    }).toEqual({ issue: "2026-12-18", time: "10:00:00-05:00", due: "2026-12-18", paymentDue: "2026-12-18" });
    checkCufe(parse((await buildInvoiceXml(db, { projectId: P1 }, draft, options)).xml));
  });

  it("sin las variables DIAN falla nombrándolas, sin valores", async () => {
    const invoiceId = await paymentInvoice();
    for (const name of ["DIAN_ENVIRONMENT", "DIAN_SOFTWARE_ID", "DIAN_SOFTWARE_PIN", "DIAN_TEST_TECHNICAL_KEY", "DIAN_TECHNICAL_KEY"]) {
      vi.stubEnv(name, "");
    }
    vi.stubEnv("DIAN_SOFTWARE_PIN", "99999");
    try {
      const error = await buildInvoiceXml(db, { projectId: P1 }, invoiceId, { piiKeyring: TEST_PII_KEYRING }).catch(
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(InvoicingError);
      expect((error as InvoicingError).code).toBe("dian_config_incomplete");
      expect((error as Error).message).toBe(
        "Configuración DIAN incompleta: faltan DIAN_ENVIRONMENT, DIAN_SOFTWARE_ID, DIAN_TEST_TECHNICAL_KEY.",
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
