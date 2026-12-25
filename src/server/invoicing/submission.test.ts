import { type Document, DOMParser, type Element } from "@xmldom/xmldom";
import { SignedXml } from "xml-crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { type MockDian, type MockHandler, type MockRequest, mockReplies, readSingleFileZip, startMockDian } from "@/test/dian-mock";
import {
  insertRange,
  insertVatRate,
  invoiceLatePayment,
  LAURA_DOCUMENT,
  storeResidentDocument,
  TEST_DIAN_ENV,
  TEST_ISSUER,
  TEST_PII_KEYRING,
  testSigningCertificate,
  type TestCertificate,
} from "@/test/invoicing-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { ADMIN, P1, seedPaymentsFixture } from "@/test/payments-fixture";

import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";

import { WSA_NS, WSSE_NS, WSU_NS } from "./dian/endpoints";
import { type DianConfig, loadDianConfig } from "./dian-env";
import { DianServiceError, InvoicingError } from "./errors";
import { signInvoice } from "./signing";
import { checkInvoiceStatus, type DianSubmissionOptions, MAX_DIAN_RESENDS, sendInvoice } from "./submission";

/**
 * Envío y consulta contra un servidor SOAP SIMULADO en localhost (nunca la DIAN
 * real), con un certificado de prueba generado aquí (nunca el real).
 */

const shared = sharedTestDb();
let sql: TestSql;
let db: Db;
const rows = async <T = Record<string, unknown>>(statement: string, params: unknown[] = []) =>
  (await sql.query<T>(statement, params)).rows;

const staff: ProjectSession = { authUserId: ADMIN, userName: "Ana", role: "admin", projectId: P1, projectName: "Proyecto A" };

const TEST_SET_ID = "0d2e2883-eb8d-4f2c-a8b3-4b2a9a1d0e11";
const ZIP_KEY = "8a1f2b3c-0000-4000-8000-00000000abcd";
/** 19/12/2026 (el día después del pago) 8:00 en Colombia: firma. 9:00: envío. */
const SIGNED_AT = new Date("2026-12-19T13:00:00.000Z");
const SENT_AT = new Date("2026-12-19T14:00:00.000Z");
const APPLICATION_RESPONSE = `<?xml version="1.0" encoding="UTF-8"?><ApplicationResponse><cbc:ResponseCode xmlns:cbc="urn:x">02</cbc:ResponseCode></ApplicationResponse>`;

let cert: TestCertificate;
let habilitacion: DianConfig;
let habilitacionSync: DianConfig;
let produccion: DianConfig;
let mock: MockDian | null = null;
let handler: MockHandler;
let output: string[];

beforeAll(() => {
  cert = testSigningCertificate();
  const certificate = { DIAN_CERT_P12_BASE64: cert.p12Base64, DIAN_CERT_PASSWORD: cert.password };
  // Las pruebas del set de pruebas fijan el método `set`; el de por defecto (`sync`) va en `habilitacionSync`.
  habilitacion = loadDianConfig({ ...TEST_DIAN_ENV, ...certificate, DIAN_TEST_SET_ID: TEST_SET_ID, DIAN_HABILITACION_METHOD: "set" });
  habilitacionSync = loadDianConfig({ ...TEST_DIAN_ENV, ...certificate });
  produccion = loadDianConfig({
    ...TEST_DIAN_ENV,
    ...certificate,
    DIAN_ENVIRONMENT: "produccion",
    DIAN_TECHNICAL_KEY: "aa11bb22cc33dd44ee55ff6677889900aabbccdd",
  });
});

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  await insertVatRate(sql);
  await insertRange(sql, { prefix: "SETP", from: 990_000_000, to: 995_000_000, validFrom: "2019-01-19", validTo: "2030-01-19" });
  await storeResidentDocument(sql);
  handler = () => mockReplies.fault("Sin respuesta configurada");
  mock = await startMockDian((request) => handler(request));
  // Todo lo que salga por consola durante la prueba, para comprobar que no hay secretos ni cédulas.
  output = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      output.push(args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack}` : String(a))).join(" "));
    });
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  await mock?.close();
  mock = null;
});

const requests = (): MockRequest[] => mock?.requests ?? [];
const options = (config = habilitacion, extra: Partial<DianSubmissionOptions> = {}): DianSubmissionOptions => ({
  config,
  issuer: TEST_ISSUER,
  endpoint: mock?.url,
  now: SENT_AT,
  timeoutMs: 2_000,
  ...extra,
});

async function signedInvoice(): Promise<{ invoiceId: string; cufe: string }> {
  const invoiceId = await invoiceLatePayment(db, sql);
  const { cufe } = await signInvoice(db, staff, invoiceId, {
    config: habilitacion,
    issuer: TEST_ISSUER,
    piiKeyring: TEST_PII_KEYRING,
    now: SIGNED_AT,
  });
  return { invoiceId, cufe };
}

const status = async () => (await rows<{ dian_status: string }>("select dian_status from invoices"))[0]?.dian_status;
const submissions = () =>
  rows<{ operation: string; track_id: string | null; file_name: string | null; response_code: string | null; is_valid: number | null; response_messages: string[] }>(
    "select operation, track_id, file_name, response_code, is_valid, response_messages from dian_submissions order by created_at, submitted_at",
  );
const alerts = () => rows<{ kind: string; reason: string }>("select kind, reason from payment_alerts where kind = 'invoice_failed'");

function parse(xml: string): Document {
  return new DOMParser({
    onError: (level, message) => {
      throw new Error(`XML mal formado (${level}): ${message}`);
    },
  }).parseFromString(xml, "text/xml");
}
const one = (node: Document | Element, ns: string, local: string): Element => {
  const found = node.getElementsByTagNameNS(ns, local)[0];
  if (!found) throw new Error(`Falta ${local}.`);
  return found;
};
const textOf = (node: Document | Element, ns: string, local: string) => one(node, ns, local).textContent ?? "";
const WCF = "http://wcf.dian.colombia";

/** El ZIP enviado en la petición (contentFile), leído como lo haría la DIAN. */
const sentZip = (request: MockRequest) => readSingleFileZip(Buffer.from(textOf(parse(request.body), WCF, "contentFile"), "base64"));

/** Comprobaciones que nunca deben fallar: nada sensible por consola. */
function expectNoSecretsInOutput(): void {
  const all = output.join("\n");
  for (const secret of [
    LAURA_DOCUMENT,
    cert.password,
    cert.p12Base64.slice(0, 40),
    TEST_DIAN_ENV.DIAN_SOFTWARE_PIN.padStart(5),
    TEST_DIAN_ENV.DIAN_TEST_TECHNICAL_KEY,
  ]) {
    expect(all).not.toContain(secret);
  }
}

describe("sendInvoice y checkInvoiceStatus en habilitación (SendTestSetAsync + GetStatusZip)", () => {
  it("envío correcto: ZIP con la nomenclatura del anexo, sent; luego válida → accepted con el ApplicationResponse", async () => {
    const { invoiceId, cufe } = await signedInvoice();
    handler = (request) =>
      request.operation === "SendTestSetAsync"
        ? mockReplies.uploaded(ZIP_KEY)
        : mockReplies.statusZip([
            { isValid: true, statusCode: "00", description: "Procesado Correctamente.", documentKey: cufe, applicationResponse: APPLICATION_RESPONSE },
          ]);

    const sent = await sendInvoice(db, staff, invoiceId, options());
    expect(sent).toEqual({ invoiceId, status: "sent", changed: true, messages: [] });
    expect(await status()).toBe("sent");

    const [upload] = requests();
    expect(upload?.operation).toBe("SendTestSetAsync");
    const body = parse(upload?.body ?? "");
    expect(textOf(body, WCF, "fileName")).toBe("z09001234560002600000001.zip");
    expect(textOf(body, WCF, "testSetId")).toBe(TEST_SET_ID);
    const zipped = sentZip(upload as MockRequest);
    expect(zipped.name).toBe("fv09001234560002600000001.xml");
    const [signed] = await rows<{ content: string }>("select content from invoice_documents where kind = 'signed_xml'");
    expect(zipped.content).toBe(signed?.content);

    const checked = await checkInvoiceStatus(db, staff, invoiceId, options());
    expect(checked).toEqual({ invoiceId, status: "accepted", changed: true, messages: [] });
    expect(requests()[1]?.operation).toBe("GetStatusZip");
    expect(textOf(parse(requests()[1]?.body ?? ""), WCF, "trackId")).toBe(ZIP_KEY);
    expect(await status()).toBe("accepted");
    expect(await rows("select kind, content from invoice_documents where kind = 'application_response'")).toEqual([
      { kind: "application_response", content: APPLICATION_RESPONSE },
    ]);
    expect(await submissions()).toEqual([
      expect.objectContaining({ operation: "SendTestSetAsync", track_id: ZIP_KEY, file_name: "z09001234560002600000001.zip" }),
      expect.objectContaining({ operation: "GetStatusZip", track_id: ZIP_KEY, response_code: "00", is_valid: 1 }),
    ]);
    const audits = await rows<{ action: string }>("select action from audit_log where action like 'invoice.%' order by id");
    expect(audits.map((a) => a.action).sort()).toEqual(["invoice.accepted", "invoice.drafted", "invoice.sent", "invoice.signed"]);
    expect(await alerts()).toEqual([]);

    // Idempotente: ya aceptada, ni se reenvía ni se vuelve a consultar.
    expect(await sendInvoice(db, staff, invoiceId, options())).toMatchObject({ status: "accepted", changed: false });
    expect(await checkInvoiceStatus(db, staff, invoiceId, options())).toMatchObject({ status: "accepted", changed: false });
    expect(requests()).toHaveLength(2);
    expectNoSecretsInOutput();
  });

  it("el consecutivo del nombre del archivo sube con cada envío del emisor en el año", async () => {
    const first = await signedInvoice();
    handler = () => mockReplies.uploaded(ZIP_KEY);
    await sendInvoice(db, staff, first.invoiceId, options());
    // Otro envío del mismo emisor (en la práctica, otra factura): siguiente número.
    await sql.query("update dian_file_sequences set last_value = last_value + 9");
    expect(await rows("select issuer_nit, year, last_value from dian_file_sequences")).toEqual([
      { issuer_nit: "900123456", year: 2026, last_value: 10 },
    ]);
    await expect(sql.query("update dian_file_sequences set last_value = 3")).rejects.toThrow();
  });

  it("respuesta pendiente: la DIAN aún no procesó el ZIP y no cambia el estado", async () => {
    const { invoiceId } = await signedInvoice();
    handler = (request) =>
      request.operation === "SendTestSetAsync"
        ? mockReplies.uploaded(ZIP_KEY)
        : mockReplies.statusZip([{ isValid: false, statusCode: "2", description: "En proceso de validación" }]);
    await sendInvoice(db, staff, invoiceId, options());

    expect(await checkInvoiceStatus(db, staff, invoiceId, options())).toEqual({ invoiceId, status: "sent", changed: false, messages: [] });
    expect(await status()).toBe("sent");
    expect(await alerts()).toEqual([]);
    expect((await submissions()).map((s) => [s.operation, s.response_code])).toEqual([
      ["SendTestSetAsync", null],
      ["GetStatusZip", "2"],
    ]);
  });

  it("rechazo con reglas: rejected, reglas guardadas sin datos personales y alerta invoice_failed con el resumen", async () => {
    const { invoiceId, cufe } = await signedInvoice();
    const rules = [
      `Regla: FAK24, Rechazo: el documento ${LAURA_DOCUMENT} del adquiriente no es válido`,
      "Regla: FAD09e, Rechazo: la fecha de emisión no coincide con la de la firma",
      "Regla: FAJ44b, Notificación: aviso informativo",
    ];
    handler = (request) =>
      request.operation === "SendTestSetAsync"
        ? mockReplies.uploaded(ZIP_KEY)
        : mockReplies.statusZip([{ isValid: false, statusCode: "99", description: "Validación contiene errores", documentKey: cufe, errors: rules }]);
    await sendInvoice(db, staff, invoiceId, options());

    const result = await checkInvoiceStatus(db, staff, invoiceId, options());
    expect(result.status).toBe("rejected");
    expect(result.messages).toEqual([
      "Regla: FAK24, Rechazo: el documento [número] del adquiriente no es válido",
      rules[1],
      rules[2],
    ]);
    expect(await status()).toBe("rejected");
    expect((await submissions())[1]).toMatchObject({ operation: "GetStatusZip", response_code: "99", is_valid: 0, response_messages: result.messages });
    const [alert] = await alerts();
    expect(alert?.reason).toBe(
      "Factura SETP990000000: La DIAN la rechazó: Regla: FAK24, Rechazo: el documento [número] del adquiriente no es válido · " +
        "Regla: FAD09e, Rechazo: la fecha de emisión no coincide con la de la firma",
    );
    const everything = JSON.stringify([await rows("select * from dian_submissions"), await rows("select * from payment_alerts"), await rows("select * from audit_log")]);
    expect(everything).not.toContain(LAURA_DOCUMENT);
    expect(await rows("select count(*) as n from invoice_documents where kind = 'application_response'")).toEqual([{ n: 0 }]);
    expectNoSecretsInOutput();
  });

  it("ZIP rechazado de entrada (sin ZipKey): rejected con los mensajes y alerta", async () => {
    const { invoiceId } = await signedInvoice();
    handler = () => mockReplies.uploaded(null, ["El nombre del archivo no cumple la nomenclatura"]);
    const result = await sendInvoice(db, staff, invoiceId, options());
    expect(result).toMatchObject({ status: "rejected", changed: true, messages: ["El nombre del archivo no cumple la nomenclatura"] });
    expect(await status()).toBe("rejected");
    expect(await alerts()).toHaveLength(1);
  });

  it("documento ya procesado (regla 90) al consultar: consulta GetStatus por CUFE", async () => {
    const { invoiceId, cufe } = await signedInvoice();
    handler = (request) => {
      if (request.operation === "SendTestSetAsync") return mockReplies.uploaded(ZIP_KEY);
      if (request.operation === "GetStatusZip") {
        return mockReplies.statusZip([{ isValid: false, statusCode: "99", documentKey: cufe, errors: ["Regla: 90, Rechazo: Documento procesado anteriormente."] }]);
      }
      return mockReplies.status({ isValid: true, statusCode: "00", documentKey: cufe, applicationResponse: APPLICATION_RESPONSE });
    };
    await sendInvoice(db, staff, invoiceId, options());
    expect(await checkInvoiceStatus(db, staff, invoiceId, options())).toMatchObject({ status: "accepted", changed: true });
    expect(requests().map((r) => r.operation)).toEqual(["SendTestSetAsync", "GetStatusZip", "GetStatus"]);
    expect(textOf(parse(requests()[2]?.body ?? ""), WCF, "trackId")).toBe(cufe);
    expect(await alerts()).toEqual([]);
  });

  it("exige la factura firmada: un borrador no se envía", async () => {
    const invoiceId = await invoiceLatePayment(db, sql);
    await expect(sendInvoice(db, staff, invoiceId, options())).rejects.toMatchObject({ code: "inconsistent_data" });
    expect(requests()).toHaveLength(0);
    await expect(checkInvoiceStatus(db, staff, invoiceId, options())).rejects.toMatchObject({ code: "inconsistent_data" });
  });

  it("con el método set y sin DIAN_TEST_SET_ID falla con un error claro que nombra la variable", async () => {
    const { invoiceId } = await signedInvoice();
    const noTestSet = loadDianConfig({
      ...TEST_DIAN_ENV,
      DIAN_CERT_P12_BASE64: cert.p12Base64,
      DIAN_CERT_PASSWORD: cert.password,
      DIAN_HABILITACION_METHOD: "set",
    });
    await expect(sendInvoice(db, staff, invoiceId, options(noTestSet))).rejects.toThrow("faltan DIAN_TEST_SET_ID");
    expect(await status()).toBe("signed");
    expect(requests()).toHaveLength(0);
  });

  it("el consejo (solo lectura) no puede enviar", async () => {
    const { invoiceId } = await signedInvoice();
    await expect(sendInvoice(db, { ...staff, role: "consejo" }, invoiceId, options())).rejects.toThrow();
    expect(requests()).toHaveLength(0);
  });
});

describe("producción (SendBillSync)", () => {
  it("la DIAN valida en el mismo envío: accepted de una vez", async () => {
    const { invoiceId, cufe } = await signedInvoice();
    handler = () => mockReplies.billSync({ isValid: true, statusCode: "00", documentKey: cufe, applicationResponse: APPLICATION_RESPONSE });
    expect(await sendInvoice(db, staff, invoiceId, options(produccion))).toMatchObject({ status: "accepted", changed: true });
    expect(requests().map((r) => r.operation)).toEqual(["SendBillSync"]);
    expect(sentZip(requests()[0] as MockRequest).name).toBe("fv09001234560002600000001.xml");
    expect(await status()).toBe("accepted");
    expect(await rows("select count(*) as n from invoice_documents where kind = 'application_response'")).toEqual([{ n: 1 }]);
  });

  it("documento ya procesado: consulta GetStatus por CUFE en lugar de fallar", async () => {
    const { invoiceId, cufe } = await signedInvoice();
    handler = (request) =>
      request.operation === "SendBillSync"
        ? mockReplies.billSync({ isValid: false, statusCode: "99", errors: [`Regla: 90, Rechazo: Documento con CUFE ${cufe} procesado anteriormente.`] })
        : mockReplies.status({ isValid: true, statusCode: "00", documentKey: cufe, applicationResponse: APPLICATION_RESPONSE });
    expect(await sendInvoice(db, staff, invoiceId, options(produccion))).toMatchObject({ status: "accepted", changed: true });
    expect(requests().map((r) => r.operation)).toEqual(["SendBillSync", "GetStatus"]);
    expect(textOf(parse(requests()[1]?.body ?? ""), WCF, "trackId")).toBe(cufe);
    expect((await submissions()).map((s) => s.operation)).toEqual(["SendBillSync", "GetStatus"]);
    expect(await alerts()).toEqual([]);
  });

  it("rechazo en el envío: rejected con las reglas y la alerta", async () => {
    const { invoiceId } = await signedInvoice();
    handler = () => mockReplies.billSync({ isValid: false, statusCode: "99", errors: ["Regla: FAU04, Rechazo: el total no cuadra"] });
    expect(await sendInvoice(db, staff, invoiceId, options(produccion))).toMatchObject({ status: "rejected" });
    expect((await alerts())[0]?.reason).toContain("Regla: FAU04, Rechazo: el total no cuadra");
  });
});

describe("habilitación con SendBillSync (--sync, set ya superado)", () => {
  it("envía con SendBillSync en lugar del set de pruebas y consulta por CUFE, aunque el documento se enviara antes al set", async () => {
    const { invoiceId, cufe } = await signedInvoice();
    handler = () => mockReplies.billSync({ isValid: true, statusCode: "00", documentKey: cufe, applicationResponse: APPLICATION_RESPONSE });
    const sync = { ...options(), habilitacionMethod: "sync" as const, statusByDocumentKey: true };
    expect(await sendInvoice(db, staff, invoiceId, sync)).toMatchObject({ status: "accepted", changed: true });
    expect(requests().map((r) => r.operation)).toEqual(["SendBillSync"]);
    expect(await status()).toBe("accepted");
  });

  it("una factura enviada al set que sigue sin respuesta se consulta con GetStatus por CUFE", async () => {
    const { invoiceId, cufe } = await signedInvoice();
    handler = () => mockReplies.uploaded(ZIP_KEY);
    expect(await sendInvoice(db, staff, invoiceId, options())).toMatchObject({ status: "sent" });
    handler = () => mockReplies.status({ isValid: true, statusCode: "00", documentKey: cufe, applicationResponse: APPLICATION_RESPONSE });
    expect(await checkInvoiceStatus(db, staff, invoiceId, { ...options(), statusByDocumentKey: true })).toMatchObject({ status: "accepted" });
    expect(requests().map((r) => r.operation)).toEqual(["SendTestSetAsync", "GetStatus"]);
    expect(textOf(parse(requests()[1]?.body ?? ""), WCF, "trackId")).toBe(cufe);
  });
});

describe("DIAN_HABILITACION_METHOD", () => {
  it("sin la variable, habilitación envía con SendBillSync (sync por defecto), sin necesitar DIAN_TEST_SET_ID", async () => {
    expect(habilitacionSync.habilitacionMethod).toBe("sync");
    expect(habilitacionSync.testSetId).toBeNull();
    const { invoiceId, cufe } = await signedInvoice();
    handler = () => mockReplies.billSync({ isValid: true, statusCode: "00", documentKey: cufe, applicationResponse: APPLICATION_RESPONSE });
    expect(await sendInvoice(db, staff, invoiceId, options(habilitacionSync))).toMatchObject({ status: "accepted" });
    expect(requests().map((r) => r.operation)).toEqual(["SendBillSync"]);
  });

  it("con set, el envío va al set de pruebas", async () => {
    const { invoiceId } = await signedInvoice();
    handler = () => mockReplies.uploaded(ZIP_KEY);
    expect(await sendInvoice(db, staff, invoiceId, options(habilitacion))).toMatchObject({ status: "sent" });
    expect(requests().map((r) => r.operation)).toEqual(["SendTestSetAsync"]);
  });
});

describe("reenvío cuando la DIAN no tiene el documento (código 66)", () => {
  const NOT_FOUND = { isValid: false, statusCode: "66", description: "TrackId no existe en los registros de la DIAN." };
  const signedXml = async () =>
    (await rows<{ content: string; sha256: string }>("select content, sha256 from invoice_documents where kind = 'signed_xml'"))[0];
  const sha256 = async (text: string) => (await import("node:crypto")).createHash("sha256").update(text, "utf8").digest("hex");
  const resentAudits = () =>
    rows<{ after: { attempt: number; fileName: string } }>("select `after` from audit_log where action = 'invoice.resent' order by created_at, id");

  /** Factura enviada al set que la DIAN perdió (como SETP990000001). */
  async function lostInvoice(): Promise<{ invoiceId: string; cufe: string }> {
    const signed = await signedInvoice();
    handler = () => mockReplies.uploaded(ZIP_KEY);
    await sendInvoice(db, staff, signed.invoiceId, options(habilitacion));
    return signed;
  }

  it("documento perdido: GetStatus por CUFE responde 66, se reenvía el MISMO XML firmado, byte a byte, y queda aceptado", async () => {
    const { invoiceId, cufe } = await lostInvoice();
    const stored = await signedXml();
    handler = (request) =>
      request.operation === "GetStatus"
        ? mockReplies.status({ ...NOT_FOUND, documentKey: cufe })
        : mockReplies.billSync({ isValid: true, statusCode: "00", documentKey: cufe, applicationResponse: APPLICATION_RESPONSE });

    expect(await checkInvoiceStatus(db, staff, invoiceId, options(habilitacionSync))).toMatchObject({ status: "accepted", changed: true });
    expect(requests().map((r) => r.operation)).toEqual(["SendTestSetAsync", "GetStatus", "SendBillSync"]);
    expect(textOf(parse(requests()[1]?.body ?? ""), WCF, "trackId")).toBe(cufe);

    const [first, resent] = [requests()[0], requests()[2]].map((r) => sentZip(r as MockRequest));
    // Byte a byte: el XML reenviado es el firmado guardado, igual al del primer envío (mismo CUFE, fecha y número).
    expect(Buffer.from(resent?.content ?? "", "utf8").equals(Buffer.from(stored?.content ?? "", "utf8"))).toBe(true);
    expect(Buffer.from(resent?.content ?? "", "utf8").equals(Buffer.from(first?.content ?? "", "utf8"))).toBe(true);
    expect(await sha256(resent?.content ?? "")).toBe(stored?.sha256);
    // Nombre nuevo: el consecutivo del archivo es por envío del .zip (anexo 6.5.8).
    expect(first?.name).toBe("fv09001234560002600000001.xml");
    expect(resent?.name).toBe("fv09001234560002600000002.xml");

    expect(await status()).toBe("accepted");
    expect((await submissions()).map((r) => [r.operation, r.response_code])).toEqual([
      ["SendTestSetAsync", null],
      ["GetStatus", "66"],
      ["SendBillSync", "00"],
    ]);
    expect(await resentAudits()).toEqual([{ after: expect.objectContaining({ attempt: 1, fileName: "z09001234560002600000002.zip" }) }]);
    expect(await rows("select kind from invoice_documents where kind = 'application_response'")).toHaveLength(1);
    expect(await rows("select id from invoice_documents where kind = 'signed_xml'")).toHaveLength(1);
    expect(await alerts()).toEqual([]);
    expectNoSecretsInOutput();
  });

  it("con el método set, el 66 llega por GetStatusZip (trackId) y el reenvío va al set con un ZipKey nuevo", async () => {
    const { invoiceId, cufe } = await lostInvoice();
    const NEW_ZIP_KEY = "8a1f2b3c-0000-4000-8000-00000000ef01";
    handler = (request) =>
      request.operation === "GetStatusZip" ? mockReplies.statusZip([{ ...NOT_FOUND, documentKey: cufe }]) : mockReplies.uploaded(NEW_ZIP_KEY);
    expect(await checkInvoiceStatus(db, staff, invoiceId, options(habilitacion))).toMatchObject({ status: "sent", changed: true });
    expect(requests().map((r) => r.operation)).toEqual(["SendTestSetAsync", "GetStatusZip", "SendTestSetAsync"]);
    expect(sentZip(requests()[2] as MockRequest).content).toBe((await signedXml())?.content);

    // La consulta siguiente usa el ZipKey del reenvío.
    handler = () => mockReplies.statusZip([{ isValid: true, statusCode: "00", documentKey: cufe, applicationResponse: APPLICATION_RESPONSE }]);
    expect(await checkInvoiceStatus(db, staff, invoiceId, options(habilitacion, { now: new Date(SENT_AT.getTime() + 60_000) }))).toMatchObject({
      status: "accepted",
    });
    expect(textOf(parse(requests()[3]?.body ?? ""), WCF, "trackId")).toBe(NEW_ZIP_KEY);
  });

  it("reenvío con respuesta de regla 90 (ya procesado): se consulta por CUFE como siempre", async () => {
    const { invoiceId, cufe } = await lostInvoice();
    let statusCalls = 0;
    handler = (request) => {
      if (request.operation === "SendBillSync") {
        return mockReplies.billSync({ isValid: false, statusCode: "99", errors: [`Regla: 90, Rechazo: Documento con CUFE ${cufe} procesado anteriormente.`] });
      }
      statusCalls += 1;
      return statusCalls === 1
        ? mockReplies.status({ ...NOT_FOUND, documentKey: cufe })
        : mockReplies.status({ isValid: true, statusCode: "00", documentKey: cufe, applicationResponse: APPLICATION_RESPONSE });
    };
    expect(await checkInvoiceStatus(db, staff, invoiceId, options(habilitacionSync))).toMatchObject({ status: "accepted" });
    expect(requests().map((r) => r.operation)).toEqual(["SendTestSetAsync", "GetStatus", "SendBillSync", "GetStatus"]);
    expect(textOf(parse(requests()[3]?.body ?? ""), WCF, "trackId")).toBe(cufe);
    expect(await status()).toBe("accepted");
    expect(await alerts()).toEqual([]);
  });

  it(`tope de ${MAX_DIAN_RESENDS} reenvíos: después no se reenvía más, error definitivo y una sola alerta invoice_failed`, async () => {
    const { invoiceId, cufe } = await lostInvoice();
    // La DIAN nunca lo registra: los reenvíos quedan «en proceso» y la consulta siguiente vuelve a dar 66.
    handler = (request) =>
      request.operation === "GetStatus"
        ? mockReplies.status({ ...NOT_FOUND, documentKey: cufe })
        : mockReplies.billSync({ isValid: false, statusCode: "2", documentKey: cufe, description: "En proceso de validación" });

    for (let attempt = 1; attempt <= MAX_DIAN_RESENDS; attempt += 1) {
      expect(await checkInvoiceStatus(db, staff, invoiceId, options(habilitacionSync))).toMatchObject({ status: "sent", changed: true });
    }
    for (let extra = 0; extra < 2; extra += 1) {
      const error = await checkInvoiceStatus(db, staff, invoiceId, options(habilitacionSync)).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(InvoicingError);
      expect(error).not.toBeInstanceOf(DianServiceError);
      expect(error).toMatchObject({ code: "dian_not_found" });
    }

    const operations = requests().map((r) => r.operation);
    expect(operations.filter((o) => o === "SendBillSync")).toHaveLength(MAX_DIAN_RESENDS);
    expect(operations.filter((o) => o === "GetStatus")).toHaveLength(MAX_DIAN_RESENDS + 2);
    expect((await resentAudits()).map((a) => a.after.attempt)).toEqual([1, 2, 3]);
    expect(await status()).toBe("sent");
    expect(await alerts()).toEqual([
      { kind: "invoice_failed", reason: "Factura SETP990000000: La DIAN no la tiene registrada (código 66) después de 3 reenvíos del mismo XML firmado." },
    ]);
    // Cada consulta y cada reenvío quedan registrados, también los que ya no reenvían.
    expect((await submissions()).filter((r) => r.operation === "GetStatus")).toHaveLength(MAX_DIAN_RESENDS + 2);
    expectNoSecretsInOutput();
  });
});

describe("errores de red y de la DIAN", () => {
  it("tiempo de espera: no cambia el estado, error reintentable y sin alerta", async () => {
    const { invoiceId } = await signedInvoice();
    handler = () => "hang";
    const error = await sendInvoice(db, staff, invoiceId, options(habilitacion, { timeoutMs: 200 })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DianServiceError);
    expect(error).toMatchObject({ code: "dian_unavailable", retryable: true });
    expect((error as Error).message).toBe("La DIAN no respondió a tiempo (SendTestSetAsync).");
    expect(await status()).toBe("signed");
    expect(await submissions()).toEqual([]);
    expect(await alerts()).toEqual([]);
  });

  it("servicio caído (HTTP 503): reintentable; la consulta tampoco cambia el estado", async () => {
    const { invoiceId } = await signedInvoice();
    handler = (request) => (request.operation === "SendTestSetAsync" ? mockReplies.uploaded(ZIP_KEY) : { status: 503, body: "Service Unavailable" });
    await sendInvoice(db, staff, invoiceId, options());
    await expect(checkInvoiceStatus(db, staff, invoiceId, options())).rejects.toMatchObject({ code: "dian_unavailable", retryable: true });
    expect(await status()).toBe("sent");
    expect(await alerts()).toEqual([]);
  });

  it("fallo SOAP de la DIAN: no reintentable, no cambia el estado y abre la alerta", async () => {
    const { invoiceId } = await signedInvoice();
    handler = () => mockReplies.fault("An error occurred when verifying security for the message.");
    const error = await sendInvoice(db, staff, invoiceId, options()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InvoicingError);
    expect(error).toMatchObject({ code: "dian_fault", retryable: false });
    expect(await status()).toBe("signed");
    expect((await alerts())[0]?.reason).toBe(
      "Factura SETP990000000: La DIAN rechazó la llamada SendTestSetAsync: An error occurred when verifying security for the message.",
    );
    expectNoSecretsInOutput();
  });
});

describe("WS-Security del mensaje SOAP", () => {
  it("SOAP 1.2 con Timestamp, BinarySecurityToken, Action y To, y la firma de To verificable con el certificado del token", async () => {
    const { invoiceId } = await signedInvoice();
    handler = () => mockReplies.uploaded(ZIP_KEY);
    await sendInvoice(db, staff, invoiceId, options());
    const [request] = requests();
    if (!request || !mock) throw new Error("Sin petición.");

    expect(request.contentType).toBe('application/soap+xml; charset=utf-8; action="http://wcf.dian.colombia/IWcfDianCustomerServices/SendTestSetAsync"');
    const envelope = parse(request.body);
    expect(envelope.documentElement?.namespaceURI).toBe("http://www.w3.org/2003/05/soap-envelope");
    expect(textOf(envelope, WSA_NS, "Action")).toBe("http://wcf.dian.colombia/IWcfDianCustomerServices/SendTestSetAsync");
    expect(textOf(envelope, WSA_NS, "To")).toBe(mock.url);
    expect(textOf(envelope, WSU_NS, "Created")).toBe("2026-12-19T14:00:00.000Z");
    expect(textOf(envelope, WSU_NS, "Expires")).toBe("2026-12-19T14:05:00.000Z");

    // Orden estricto en Security: Timestamp, token y firma.
    const security = one(envelope, WSSE_NS, "Security");
    expect(Array.from(security.childNodes).filter((n) => n.nodeType === 1).map((n) => (n as Element).localName)).toEqual([
      "Timestamp",
      "BinarySecurityToken",
      "Signature",
    ]);
    const token = one(security, WSSE_NS, "BinarySecurityToken");
    const pem = `-----BEGIN CERTIFICATE-----\n${(token.textContent ?? "").match(/.{1,64}/g)?.join("\n")}\n-----END CERTIFICATE-----\n`;
    expect(pem.replace(/\s/g, "")).toBe(cert.signerPem.replace(/\r?\n|\r/g, "").replace(/\s/g, ""));
    const reference = one(one(security, "http://www.w3.org/2000/09/xmldsig#", "KeyInfo"), WSSE_NS, "Reference");
    expect(reference.getAttribute("URI")).toBe(`#${token.getAttributeNS(WSU_NS, "Id")}`);

    const signature = one(security, "http://www.w3.org/2000/09/xmldsig#", "Signature");
    const verify = (xml: string) => {
      const verifier = new SignedXml({ publicCert: pem, idMode: "wssecurity", getCertFromKeyInfo: () => null });
      verifier.loadSignature(signature.toString());
      try {
        return verifier.checkSignature(xml);
      } catch {
        return false;
      }
    };
    expect(verify(request.body)).toBe(true);
    expect(signature.getElementsByTagNameNS("http://www.w3.org/2000/09/xmldsig#", "Reference")[0]?.getAttribute("URI")).toBe(
      `#${one(envelope, WSA_NS, "To").getAttributeNS(WSU_NS, "Id")}`,
    );
    // Cambiar el destino invalida la firma.
    expect(verify(request.body.replace(`>${mock.url}<`, ">https://otro.example/<"))).toBe(false);

    // Ni el PIN, ni la clave técnica, ni la contraseña, ni el .p12, ni la cédula van en el mensaje.
    for (const secret of [cert.password, cert.p12Base64.slice(0, 40), TEST_DIAN_ENV.DIAN_TEST_TECHNICAL_KEY, LAURA_DOCUMENT]) {
      expect(request.body).not.toContain(secret);
    }
  });
});
