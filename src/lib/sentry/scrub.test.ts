import type { ErrorEvent } from "@sentry/nextjs";
import { describe, expect, it, vi } from "vitest";

import { initSentry, type SentryOptions } from "./options";
import { FILTERED, scrubBreadcrumb, scrubEvent, scrubText } from "./scrub";

const CEDULA = "1020304050";
const PHONE = "+57 322 894 7812";
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJh";
const SESSION_COOKIE = "sb-access-token=abc123secretvalue";
const LOT_ID = "8f14e45f-1234-4abc-8def-123456789012";
const TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736";

const SECRETS = [CEDULA, "1.020.304.050", PHONE, "3228947812", JWT, "abc123secretvalue", "prv_test_XYZ", "ana@demo.co", "laura@correo.co"];

function dirtyEvent(): ErrorEvent {
  return {
    type: undefined,
    event_id: "a".repeat(32),
    message: `Ingreso fallido para la cédula ${CEDULA}`,
    user: { id: "u1", email: "ana@demo.co", ip_address: "190.1.2.3", username: "ana" },
    request: {
      method: "POST",
      url: `https://portal.test/portal/pagos?token=${JWT}&cedula=${CEDULA}`,
      query_string: `cedula=${CEDULA}`,
      cookies: { "sb-access-token": "abc123secretvalue" },
      data: { documentNumber: CEDULA, phone: PHONE },
      headers: {
        cookie: SESSION_COOKIE,
        authorization: `Bearer ${JWT}`,
        "x-wompi-key": "prv_test_XYZ",
        "user-agent": "Mozilla/5.0",
      },
      env: { DOCUMENT_HMAC_SECRET: "no" },
    },
    exception: {
      values: [
        {
          type: "UserError",
          value: `Residente 1.020.304.050 con celular ${PHONE} no encontrado en el lote ${LOT_ID}; saldo $1.074.220`,
          stacktrace: {
            frames: [{ filename: "app:///login-service.js", lineno: 42, vars: { cedula: CEDULA, token: JWT } }],
          },
        },
      ],
    },
    breadcrumbs: [
      { category: "console", message: `buscando ${CEDULA} y laura@correo.co` },
      { category: "fetch", data: { url: `/api/x?phone=3228947812`, method: "GET", status_code: 500 } },
    ],
    extra: { form: { cedula: CEDULA, block: "4" }, note: `tel 3228947812` },
    tags: { lot: LOT_ID },
    contexts: { trace: { trace_id: TRACE_ID, span_id: "b".repeat(16) }, auth: { accessToken: JWT } },
  };
}

describe("scrubEvent (Habeas Data)", () => {
  it("no deja salir cédulas, teléfonos, tokens, cookies, correos ni cuerpos de la petición", () => {
    const clean = scrubEvent(dirtyEvent());
    const json = JSON.stringify(clean);
    for (const secret of SECRETS) expect(json).not.toContain(secret);

    expect(clean.user).toBeUndefined();
    expect(clean.request).toEqual({ method: "POST", url: "https://portal.test/portal/pagos", headers: { "user-agent": "Mozilla/5.0" } });
    expect(clean.exception?.values?.[0]?.stacktrace?.frames?.[0]).toEqual({ filename: "app:///login-service.js", lineno: 42 });
    expect(clean.breadcrumbs?.[1]?.data?.url).toBe("/api/x");
    expect(clean.extra).toEqual({ form: { cedula: FILTERED, block: "4" }, note: `tel ${FILTERED}` });
    expect(clean.contexts?.auth).toEqual({ accessToken: FILTERED });
  });

  it("conserva lo útil para depurar: tipo de error, ids, montos y trazas", () => {
    const clean = scrubEvent(dirtyEvent());
    expect(clean.exception?.values?.[0]?.type).toBe("UserError");
    expect(clean.exception?.values?.[0]?.value).toBe(
      `Residente ${FILTERED} con celular ${FILTERED} no encontrado en el lote ${LOT_ID}; saldo $1.074.220`,
    );
    expect(clean.tags).toEqual({ lot: LOT_ID });
    expect(clean.contexts?.trace).toEqual({ trace_id: TRACE_ID, span_id: "b".repeat(16) });
    expect(clean.event_id).toBe("a".repeat(32));
  });

  it("no modifica el evento original", () => {
    const event = dirtyEvent();
    scrubEvent(event);
    expect(event.message).toContain(CEDULA);
  });
});

describe("scrubText", () => {
  it.each([
    [`cédula ${CEDULA}`, `cédula ${FILTERED}`],
    ["cédula 52.123.456", `cédula ${FILTERED}`],
    ["llamar al 3228947812", `llamar al ${FILTERED}`],
    ["llamar al +573228947812", `llamar al ${FILTERED}`],
    [`Authorization: Bearer ${JWT}`, `Authorization: Bearer ${FILTERED}`],
    ["llave prod_events_abc123", `llave ${FILTERED}`],
    ["https://x.co/a?b=1#c", `https://x.co/a?${FILTERED}#c`],
    // No son datos personales.
    ["pago de $1.074.220", "pago de $1.074.220"],
    ["periodo 2026-12-01", "periodo 2026-12-01"],
    [`lote ${LOT_ID}`, `lote ${LOT_ID}`],
    ["Manzana 4 · Lote 12", "Manzana 4 · Lote 12"],
  ])("%s → %s", (input, expected) => {
    expect(scrubText(input)).toBe(expected);
  });
});

describe("scrubBreadcrumb", () => {
  it("limpia el mensaje y la URL de las peticiones", () => {
    expect(
      scrubBreadcrumb({ category: "xhr", message: `doc ${CEDULA}`, data: { url: "/portal?x=1", body: "cedula=1" } }),
    ).toEqual({ category: "xhr", message: `doc ${FILTERED}`, data: { url: "/portal", body: FILTERED } });
  });
});

describe("opciones de Sentry", () => {
  it("sin DSN no inicializa nada", () => {
    const init = vi.fn();
    expect(initSentry(undefined, init)).toBe(false);
    expect(initSentry("", init)).toBe(false);
    expect(initSentry("   ", init)).toBe(false);
    expect(init).not.toHaveBeenCalled();
  });

  it("con DSN inicializa sin recolectar datos personales y con el filtro en cada salida", () => {
    const init = vi.fn<(options: SentryOptions) => void>();
    expect(initSentry("https://key@o1.ingest.sentry.io/1", init)).toBe(true);
    const options = init.mock.calls[0]?.[0];
    if (!options?.beforeSend) throw new Error("falta beforeSend");
    expect(options).not.toHaveProperty("sendDefaultPii", true);
    expect(options.dataCollection).toMatchObject({
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
    });
    const sent = options.beforeSend(dirtyEvent(), {});
    for (const secret of SECRETS) expect(JSON.stringify(sent)).not.toContain(secret);
  });
});
