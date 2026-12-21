import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { type WompiEvent, verifyEventChecksum, wompiEventSchema } from "./events";

// Datos del ejemplo de la documentación de Wompi (Eventos). OJO: el checksum que
// publica la documentación ("por ejemplo", 3476DDA5…) no es el SHA-256 de la
// cadena que ella misma muestra; el valor de abajo se calculó aparte (Python,
// hashlib) con el algoritmo documentado. Falta confirmarlo con un evento real
// de Sandbox cuando haya llaves.
const DOCS_SECRET = "prod_events_OcHnIzeBl5socpwByQ4hA52Em3USQ93Z";
const docsEvent = (): WompiEvent =>
  wompiEventSchema.parse({
    event: "transaction.updated",
    data: {
      transaction: {
        id: "1234-1610641025-49201",
        amount_in_cents: 4490000,
        reference: "MZQ3X2DE2SMX",
        customer_email: "juan.perez@gmail.com",
        currency: "COP",
        payment_method_type: "NEQUI",
        redirect_url: "https://mitienda.com.co/pagos/redireccion",
        status: "APPROVED",
        shipping_address: null,
        payment_link_id: null,
        payment_source_id: null,
      },
    },
    environment: "prod",
    signature: {
      properties: ["transaction.id", "transaction.status", "transaction.amount_in_cents"],
      checksum: "5A18EC5E8FDB7DF463E9F94774CBA8F583BA21BD04A09CEFF2EA68A4BC0AEFBE",
    },
    timestamp: 1530291411,
    sent_at: "2018-07-20T16:45:05.000Z",
  });

describe("verifyEventChecksum", () => {
  it("acepta el ejemplo de la documentación con el algoritmo documentado", () => {
    expect(verifyEventChecksum(docsEvent(), DOCS_SECRET)).toBe(true);
  });

  it("compara sin importar mayúsculas, también con el encabezado X-Event-Checksum", () => {
    const event = docsEvent();
    const lower = event.signature.checksum.toLowerCase();
    expect(verifyEventChecksum({ ...event, signature: { ...event.signature, checksum: lower } }, DOCS_SECRET)).toBe(true);
    expect(verifyEventChecksum(event, DOCS_SECRET, lower)).toBe(true);
    expect(verifyEventChecksum(event, DOCS_SECRET, "0".repeat(64))).toBe(false);
    expect(verifyEventChecksum(event, DOCS_SECRET, "no-es-hex")).toBe(false);
  });

  it("rechaza otro secreto, un dato alterado, otro timestamp o propiedades que no existen", () => {
    const event = docsEvent();
    expect(verifyEventChecksum(event, "prod_events_otro")).toBe(false);
    expect(verifyEventChecksum(event, "")).toBe(false);
    const tx = event.data.transaction as Record<string, unknown>;
    expect(verifyEventChecksum({ ...event, data: { transaction: { ...tx, amount_in_cents: 100 } } }, DOCS_SECRET)).toBe(false);
    expect(verifyEventChecksum({ ...event, timestamp: event.timestamp + 1 }, DOCS_SECRET)).toBe(false);
    const missing = { ...event, signature: { ...event.signature, properties: ["transaction.nope"] } };
    expect(verifyEventChecksum(missing, DOCS_SECRET)).toBe(false);
    const object = { ...event, signature: { ...event.signature, properties: ["transaction"] } };
    expect(verifyEventChecksum(object, DOCS_SECRET)).toBe(false);
  });

  it("usa las propiedades que indique el evento, no una lista fija", () => {
    const event = docsEvent();
    const properties = ["transaction.reference", "transaction.currency"];
    const checksum = createHash("sha256").update(`MZQ3X2DE2SMXCOP${event.timestamp}${DOCS_SECRET}`).digest("hex");
    expect(verifyEventChecksum({ ...event, signature: { properties, checksum } }, DOCS_SECRET)).toBe(true);
  });

  it("el esquema rechaza firmas o timestamps mal formados", () => {
    const base = { event: "transaction.updated", data: {}, timestamp: 1 };
    expect(wompiEventSchema.safeParse({ ...base, signature: { properties: ["a"], checksum: "xyz" } }).success).toBe(false);
    expect(wompiEventSchema.safeParse({ ...base, signature: { properties: ["../a"], checksum: "a".repeat(64) } }).success).toBe(false);
    expect(wompiEventSchema.safeParse({ ...base, timestamp: "1", signature: { properties: ["a"], checksum: "a".repeat(64) } }).success).toBe(false);
  });
});
