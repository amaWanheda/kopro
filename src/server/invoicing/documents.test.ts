import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { inflateRawSync } from "node:zlib";

import jsQR from "jsqr";
import { extractImages, extractText, getDocumentProxy } from "unpdf";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ZodError } from "zod";

import {
  insertRange,
  invoiceLatePayment,
  insertVatRate,
  storeResidentDocument,
  TEST_DIAN_ENV,
  TEST_ISSUER,
  TEST_PII_KEYRING,
  testSigningCertificate,
} from "@/test/invoicing-fixture";
import { testApplicationResponse } from "@/test/dian-mock";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { ADMIN, L2, L3, NOW, P1, P2, pedroSession, residentSession, seedPaymentsFixture } from "@/test/payments-fixture";

import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";

import { systemInvoicingActor } from "./actor";
import { issueManualCreditNote, processCreditNoteRequest } from "./credit-notes";
import { localDevDelivery } from "./delivery";
import { type DianConfig, loadDianConfig } from "./dian-env";
import { customerFiles, deliverDocument, ensureAttachedDocument, prepareDelivery } from "./documents";
import { DocumentNotFoundError, downloadDocument, listResidentDocuments } from "./downloads";
import { signCreditNote, signInvoice } from "./signing";
import { hasXmllint, validateAttachedDocumentXsd } from "./ubl/xsd-validate";

/**
 * Fase 4a: AttachedDocument, representación gráfica (PDF), paquete ZIP,
 * entrega y descargas. Nada sale a la DIAN: la aceptación se simula en la base
 * con un ApplicationResponse de prueba, y se firma con un certificado de PRUEBA.
 */

const shared = sharedTestDb();
let sql: TestSql;
let db: Db;
const rows = async <T = Record<string, unknown>>(statement: string, params: unknown[] = []) =>
  (await sql.query<T>(statement, params)).rows;
const text = (value: unknown) => (Buffer.isBuffer(value) ? value.toString("utf8") : String(value));

const staff = (role: ProjectSession["role"] = "admin", projectId = P1): ProjectSession => ({
  authUserId: ADMIN,
  userName: "Ana",
  role,
  projectId,
  projectName: "Proyecto A",
});
/** El día después de la emisión: el contenedor se genera después de la respuesta de la DIAN. */
const LATER = new Date("2026-12-19T15:00:00.000Z");

let config: DianConfig;
let invoiceId: string;
let deliveryDir: string | null = null;

beforeAll(() => {
  const cert = testSigningCertificate();
  config = loadDianConfig({ ...TEST_DIAN_ENV, DIAN_CERT_P12_BASE64: cert.p12Base64, DIAN_CERT_PASSWORD: cert.password });
});

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  await insertVatRate(sql);
  await insertRange(sql, { prefix: "SETP", from: 990_000_000, to: 995_000_000, validFrom: "2019-01-19", validTo: "2030-01-19" });
  await storeResidentDocument(sql);
  invoiceId = await invoiceLatePayment(db, sql);
  await signInvoice(db, staff(), invoiceId, { config, issuer: TEST_ISSUER, piiKeyring: TEST_PII_KEYRING, now: NOW });
});

afterEach(async () => {
  if (deliveryDir) await rm(deliveryDir, { recursive: true, force: true });
  deliveryDir = null;
});

/** La DIAN acepta la factura (simulado): estado y ApplicationResponse, como deja la consulta. */
async function accept(id = invoiceId): Promise<void> {
  const [invoice] = await rows<{ cufe: string }>("select cufe from invoices where id = ?", [id]);
  const response = testApplicationResponse(invoice?.cufe ?? "");
  await sql.query("update invoices set dian_status = 'sent' where id = ?", [id]);
  await sql.query("update invoices set dian_status = 'accepted' where id = ?", [id]);
  await sql.query(
    "insert into invoice_documents (id, project_id, invoice_id, kind, content, sha256) values (uuid(), ?, ?, 'application_response', ?, sha2(?, 256))",
    [P1, id, response, response],
  );
}

const attach = (now = LATER) =>
  ensureAttachedDocument(db, systemInvoicingActor(P1), { kind: "invoice", id: invoiceId }, { config, issuer: TEST_ISSUER, now });

async function invoiceFacts(): Promise<{ cufe: string; label: string }> {
  const [row] = await rows<{ cufe: string; prefix: string; number: number }>("select cufe, prefix, number from invoices where id = ?", [invoiceId]);
  if (!row) throw new Error("debería existir la factura");
  return { cufe: row.cufe, label: `${row.prefix}${row.number}` };
}

/** Lee un ZIP de `zipFiles` (deflate, sin descriptores): nombre → contenido. */
function unzip(zip: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    const compressed = zip.readUInt32LE(offset + 18);
    const nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);
    const name = zip.subarray(offset + 30, offset + 30 + nameLength).toString("ascii");
    const start = offset + 30 + nameLength + extraLength;
    files.set(name, inflateRawSync(zip.subarray(start, start + compressed)));
    offset = start + compressed;
  }
  return files;
}

describe("AttachedDocument", () => {
  it("solo se genera para un documento aceptado", async () => {
    await expect(attach()).rejects.toThrow(/aún no está aceptada/);
    expect(await rows("select id from invoice_documents where kind = 'attached_document'")).toEqual([]);
  });

  it("generarlo dos veces, también a la vez, deja un solo documento firmado con su nombre del anexo", async () => {
    await accept();
    const [first, second] = await Promise.all([attach(), attach()]);
    expect([first.created, second.created].sort()).toEqual([false, true]);
    expect(second.documentId).toBe(first.documentId);
    const third = await attach(new Date("2026-12-20T15:00:00.000Z"));
    expect(third).toEqual({ documentId: first.documentId, fileName: first.fileName, created: false });

    const documents = await rows<{ file_name: string }>("select file_name from invoice_documents where kind = 'attached_document'");
    expect(documents).toHaveLength(1);
    // `ad` + NIT del emisor (10 dígitos) + 000 + año + consecutivo hexadecimal de los contenedores.
    expect(documents[0]?.file_name).toBe("ad09001234560002600000001.xml");
    expect(await rows("select last_value from dian_file_sequences where document_type = 'ad'")).toEqual([{ last_value: 1 }]);
    const audits = await rows("select actor_type from audit_log where action = 'invoice.attached_document_created'");
    expect(audits).toEqual([{ actor_type: "system" }]);
  });

  it.skipIf(!hasXmllint())("es válido contra el XSD de UBL 2.1 y contiene el XML firmado y la respuesta de la DIAN", async () => {
    await accept();
    await attach();
    const [doc] = await rows<{ content: unknown }>("select content from invoice_documents where kind = 'attached_document'");
    const [signed] = await rows<{ content: unknown }>("select content from invoice_documents where kind = 'signed_xml'");
    const xml = text(doc?.content);
    const validation = validateAttachedDocumentXsd(xml);
    expect(validation.errors).toEqual([]);
    expect(validation.ok).toBe(true);

    const { cufe, label } = await invoiceFacts();
    expect(xml).toContain("<cbc:CustomizationID>Documentos adjuntos</cbc:CustomizationID>");
    expect(xml).toContain("<cbc:DocumentType>Contenedor de Factura Electrónica</cbc:DocumentType>");
    expect(xml).toContain(`<cbc:ParentDocumentID>${label}</cbc:ParentDocumentID>`);
    expect(xml).toContain(`<cbc:UUID schemeName="CUFE-SHA384">${cufe}</cbc:UUID>`);
    expect(xml).toContain("<cbc:ValidationResultCode>02</cbc:ValidationResultCode>");
    expect(xml).toContain("<cbc:IssueDate>2026-12-19</cbc:IssueDate>");
    // El XML firmado, tal cual, en CDATA; la firma del contenedor en su única extensión.
    expect(xml).toContain(`<![CDATA[${text(signed?.content)}]]>`);
    expect(xml).toContain("<ds:Signature");
  });
});

describe("representación gráfica (PDF)", () => {
  it("lleva el CUFE, el código QR del anexo, los datos de la resolución y la mención de software propio", async () => {
    await accept();
    const files = await customerFiles(db, P1, { kind: "invoice", id: invoiceId }, { withZip: false });
    const { cufe, label } = await invoiceFacts();
    const pdf = await getDocumentProxy(new Uint8Array(files.pdf.content));
    const { text: content } = await extractText(pdf, { mergePages: true });
    const compact = content.replace(/\s+/g, "");
    expect(compact).toContain(cufe);
    expect(compact).toContain(`No.${label}`);
    expect(content).toContain("Autorización de numeración de facturación DIAN No. 18760000001 del 01/01/2026");
    expect(compact).toContain("rangodelSETP990000000alSETP995000000");
    expect(content).toContain("vigente del 19/01/2019 al 19/01/2030");
    expect(content).toContain("software propio «Kopro»");
    expect(content).toContain("Forma de pago");
    expect(content).toContain("Contado (1)");
    expect(content).toContain("Transferencia débito bancaria (PSE) (47)");
    expect(content).toMatch(/\$\d{1,3}(\.\d{3})+/);
    expect(content).toContain("Laura Gómez");

    // El QR (en todas las páginas) se lee de la imagen y trae los campos del anexo 11.7.
    expect(pdf.numPages).toBe(2);
    for (let page = 1; page <= pdf.numPages; page++) {
      const decoded = (await extractImages(pdf, page))
        .map((image) => jsQR(new Uint8ClampedArray(image.data), image.width, image.height))
        .find((qr) => qr !== null);
      expect(decoded?.data).toContain(`NumFac: ${label}`);
      expect(decoded?.data).toContain(`CUFE: ${cufe}`);
      expect(decoded?.data).toContain("ValOtroIm: 0.00");
      expect(decoded?.data).toContain(`https://catalogo-vpfe-hab.dian.gov.co/document/searchqr?documentkey=${cufe}`);
    }
  });
});

describe("nota crédito", () => {
  it.skipIf(!hasXmllint())("PDF con la factura referenciada y el motivo, y AttachedDocument válido con su CUDE", async () => {
    await accept();
    const [line] = await rows<{ id: string }>("select id from invoice_lines where invoice_id = ? and concept = 'ordinary_fee' limit 1", [
      invoiceId,
    ]);
    if (!line) throw new Error("debería haber una cuota ordinaria");
    const manual = await issueManualCreditNote(
      db,
      staff(),
      { invoiceId, reason: "Cuota corregida por la administración", lines: [{ invoiceLineId: line.id, amount: 50_000 }] },
      NOW,
    );
    const processed = await processCreditNoteRequest(db, manual.requestId, { issuer: TEST_ISSUER, now: LATER });
    if (processed.status !== "done" || !processed.creditNoteIds[0]) throw new Error("debería crear la nota");
    const creditNoteId = processed.creditNoteIds[0];
    const signed = await signCreditNote(db, staff(), creditNoteId, { config, issuer: TEST_ISSUER, piiKeyring: TEST_PII_KEYRING, now: LATER });
    const response = testApplicationResponse(signed.cude, "2026-12-19", "10:00:05-05:00");
    await sql.query("update credit_notes set dian_status = 'sent' where id = ?", [creditNoteId]);
    await sql.query("update credit_notes set dian_status = 'accepted' where id = ?", [creditNoteId]);
    await sql.query(
      "insert into credit_note_documents (id, project_id, credit_note_id, kind, content, sha256) values (uuid(), ?, ?, 'application_response', ?, sha2(?, 256))",
      [P1, creditNoteId, response, response],
    );

    const ref = { kind: "credit_note", id: creditNoteId };
    const attached = await ensureAttachedDocument(db, systemInvoicingActor(P1), ref, { config, issuer: TEST_ISSUER, now: LATER });
    const [doc] = await rows<{ content: unknown }>("select content from credit_note_documents where kind = 'attached_document'");
    const xml = text(doc?.content);
    expect(validateAttachedDocumentXsd(xml).errors).toEqual([]);
    expect(xml).toContain(`<cbc:UUID schemeName="CUDE-SHA384">${signed.cude}</cbc:UUID>`);

    const files = await customerFiles(db, P1, ref);
    expect(files.zip.name).toBe(attached.fileName.replace(/^ad/, "z").replace(/\.xml$/, ".zip"));
    const { label } = await invoiceFacts();
    const { text: content } = await extractText(await getDocumentProxy(new Uint8Array(files.pdf.content)), { mergePages: true });
    expect(content).toContain("Nota crédito electrónica".toUpperCase());
    expect(content).toContain("Factura referenciada");
    expect(content).toContain(label);
    expect(content).toContain("Cuota corregida por la administración");
    expect(content.replace(/\s+/g, "")).toContain(signed.cude);
    // El residente también la ve en «Mis facturas», con su factura.
    expect(await listResidentDocuments(db, residentSession())).toContainEqual(
      expect.objectContaining({ kind: "credit_note", id: creditNoteId, invoiceNumber: label }),
    );
  });
});

describe("entrega", () => {
  it("queda pendiente una sola vez; sin proveedor sigue pendiente; la carpeta local recibe el ZIP con el contenedor y el PDF", async () => {
    await accept();
    await attach();
    const ref = { kind: "invoice", id: invoiceId };
    const actor = systemInvoicingActor(P1);
    const first = await prepareDelivery(db, actor, ref);
    expect(await prepareDelivery(db, actor, ref)).toEqual({ deliveryId: first.deliveryId, created: false });
    expect(await rows("select status, attempts from document_deliveries")).toEqual([{ status: "pending_delivery", attempts: 0 }]);

    expect(await deliverDocument(db, actor, ref, null)).toBe("no_provider");
    expect(await rows("select status from document_deliveries")).toEqual([{ status: "pending_delivery" }]);

    deliveryDir = await mkdtemp(path.join(tmpdir(), "kopro-deliveries-"));
    expect(await deliverDocument(db, actor, ref, localDevDelivery(deliveryDir))).toBe("delivered");
    expect(await deliverDocument(db, actor, ref, localDevDelivery(deliveryDir))).toBe("already_delivered");
    expect(await rows("select status, channel, attempts from document_deliveries")).toEqual([
      { status: "delivered", channel: "local_dev", attempts: 1 },
    ]);

    const zipName = "z09001234560002600000001.zip";
    const files = unzip(await readFile(path.join(deliveryDir, P1, zipName)));
    expect([...files.keys()]).toEqual(["ad09001234560002600000001.xml", "ad09001234560002600000001.pdf"]);
    expect(files.get("ad09001234560002600000001.pdf")?.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    expect(files.get("ad09001234560002600000001.xml")?.toString("utf8")).toContain("<AttachedDocument");
  });

  it("un fallo del proveedor suma un intento, guarda el motivo sin datos personales y se relanza para reintentar", async () => {
    await accept();
    await attach();
    const ref = { kind: "invoice", id: invoiceId };
    await prepareDelivery(db, systemInvoicingActor(P1), ref);
    const failing = { channel: "local_dev", deliver: async () => Promise.reject(new TypeError("disco lleno")) };
    await expect(deliverDocument(db, systemInvoicingActor(P1), ref, failing)).rejects.toThrow("disco lleno");
    expect(await rows("select status, attempts, last_error from document_deliveries")).toEqual([
      { status: "pending_delivery", attempts: 1, last_error: "local_dev: TypeError" },
    ]);
  });
});

describe("descargas", () => {
  const pdfOf = (kind: "factura" | "nota-credito" = "factura") => ({ tipo: kind, id: invoiceId, formato: "pdf" });

  it("el residente descarga el PDF y el ZIP de su factura, y cada descarga queda en audit_log", async () => {
    await accept();
    await attach();
    const pdf = await downloadDocument(db, { kind: "resident", session: residentSession() }, pdfOf());
    expect(pdf.contentType).toBe("application/pdf");
    expect(pdf.name).toBe("ad09001234560002600000001.pdf");
    const zip = await downloadDocument(db, { kind: "resident", session: residentSession() }, { ...pdfOf(), formato: "zip" });
    expect(zip.name).toBe("z09001234560002600000001.zip");
    expect(await listResidentDocuments(db, residentSession())).toEqual([
      expect.objectContaining({ kind: "invoice", id: invoiceId, invoiceNumber: null }),
    ]);

    const audits = await rows<{ action: string; actor_type: string; after: unknown }>(
      "select action, actor_type, `after` from audit_log where action = 'invoice.downloaded' order by id",
    );
    expect(audits.map((a) => [a.action, a.actor_type])).toEqual([
      ["invoice.downloaded", "resident"],
      ["invoice.downloaded", "resident"],
    ]);
    // Sin cédulas en la auditoría.
    expect(JSON.stringify(audits)).not.toContain("1020304050");
  });

  it("un residente no descarga la factura de otro lote, de otro proyecto ni de otro residente del mismo lote", async () => {
    await accept();
    const forbidden = [
      residentSession({ lotId: L2, lotLabel: "Manzana 4 · Lote 13" }),
      residentSession({ projectId: P2, lotId: L3, projectName: "Proyecto B" }),
      pedroSession(),
    ];
    for (const session of forbidden) {
      await expect(downloadDocument(db, { kind: "resident", session }, pdfOf())).rejects.toBeInstanceOf(DocumentNotFoundError);
      expect(await listResidentDocuments(db, session)).toEqual([]);
    }
    // Un id que no es de una nota crédito tampoco revela nada.
    await expect(downloadDocument(db, { kind: "resident", session: residentSession() }, pdfOf("nota-credito"))).rejects.toBeInstanceOf(
      DocumentNotFoundError,
    );
    expect(await rows("select id from audit_log where action like '%.downloaded'")).toEqual([]);
  });

  it("la administración descarga las de su proyecto (también consejo y contador), no las de otro proyecto", async () => {
    await accept();
    for (const role of ["admin", "consejo", "contador"] as const) {
      const file = await downloadDocument(db, { kind: "staff", session: staff(role) }, pdfOf());
      expect(file.contentType).toBe("application/pdf");
    }
    await expect(downloadDocument(db, { kind: "staff", session: staff("admin", P2) }, pdfOf())).rejects.toBeInstanceOf(DocumentNotFoundError);
    expect(await rows("select actor_type from audit_log where action = 'invoice.downloaded'")).toHaveLength(3);
  });

  it("una factura aún no aceptada o unos parámetros inválidos no se descargan", async () => {
    await expect(downloadDocument(db, { kind: "staff", session: staff() }, pdfOf())).rejects.toBeInstanceOf(DocumentNotFoundError);
    await expect(downloadDocument(db, { kind: "staff", session: staff() }, { tipo: "factura", id: "x", formato: "pdf" })).rejects.toBeInstanceOf(
      ZodError,
    );
    await expect(downloadDocument(db, { kind: "staff", session: staff() }, { ...pdfOf(), formato: "xml" })).rejects.toBeInstanceOf(ZodError);
  });
});
