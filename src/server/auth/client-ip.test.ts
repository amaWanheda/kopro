import { describe, expect, it } from "vitest";

import { clientIpFrom, UNKNOWN_IP } from "./client-ip";

const request = (values: Record<string, string>) => new Headers(values);

describe("clientIpFrom", () => {
  it("sin cabecera de confianza no lee ninguna, ni siquiera x-forwarded-for", () => {
    expect(clientIpFrom(request({ "x-forwarded-for": "190.0.0.1", "x-real-ip": "190.0.0.2" }), "")).toBe(UNKNOWN_IP);
  });

  it("lee solo la cabecera configurada", () => {
    const headers = request({ "x-forwarded-for": "6.6.6.6", "x-real-ip": "190.0.0.2" });
    expect(clientIpFrom(headers, "x-real-ip")).toBe("190.0.0.2");
  });

  it("de una lista toma la última entrada, la que agregó el proxy de confianza", () => {
    // El cliente puede inventar las primeras.
    expect(clientIpFrom(request({ "x-forwarded-for": "6.6.6.6, 190.0.0.1" }), "x-forwarded-for")).toBe("190.0.0.1");
    expect(clientIpFrom(request({ "x-forwarded-for": "2001:db8::1" }), "x-forwarded-for")).toBe("2001:db8::1");
  });

  it("sin IP válida en la cabecera cuenta como desconocida", () => {
    expect(clientIpFrom(request({}), "x-real-ip")).toBe(UNKNOWN_IP);
    expect(clientIpFrom(request({ "x-real-ip": "no-es-ip" }), "x-real-ip")).toBe(UNKNOWN_IP);
  });
});
