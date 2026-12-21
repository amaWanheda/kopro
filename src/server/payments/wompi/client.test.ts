import { describe, expect, it, vi } from "vitest";

import { getTransaction, WompiApiError } from "./client";

const config = { apiBaseUrl: "https://sandbox.wompi.co/v1", privateKey: "prv_test_SECRETA" } as const;
const TX_ID = "1234-1610641025-49201";

const body = (data: Record<string, unknown> = {}) => ({
  data: {
    id: TX_ID,
    created_at: "2026-12-17T15:00:00.000Z",
    finalized_at: "2026-12-17T15:01:30.000Z",
    amount_in_cents: 34_800_000,
    reference: "KP-ABC123",
    customer_email: "laura@example.com",
    currency: "COP",
    payment_method_type: "PSE",
    payment_method: { type: "PSE", extra: { bank_name: "Banco" } },
    status: "APPROVED",
    status_message: null,
    ...data,
  },
});

function fakeFetch(response: Response | (() => Promise<Response>)) {
  return vi.fn<typeof fetch>(async () => (typeof response === "function" ? response() : response.clone()));
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

describe("getTransaction", () => {
  it("consulta GET /transactions/{id} con la llave privada como Bearer", async () => {
    const fetch = fakeFetch(json(body()));
    await getTransaction({ config, fetch }, TX_ID);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe(`https://sandbox.wompi.co/v1/transactions/${TX_ID}`);
    expect(init?.method).toBe("GET");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer prv_test_SECRETA");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("devuelve la transacción tipada, con el estado en minúscula y sin datos personales", async () => {
    const tx = await getTransaction({ config, fetch: fakeFetch(json(body())) }, TX_ID);
    expect(tx).toEqual({
      id: TX_ID,
      reference: "KP-ABC123",
      status: "approved",
      statusMessage: null,
      amountInCents: 34_800_000,
      currency: "COP",
      paymentMethodType: "PSE",
      createdAt: new Date("2026-12-17T15:00:00.000Z"),
      finalizedAt: new Date("2026-12-17T15:01:30.000Z"),
    });
    expect(JSON.stringify(tx)).not.toContain("laura@example.com");
  });

  it.each([
    ["PENDING", "pending"],
    ["DECLINED", "declined"],
    ["VOIDED", "voided"],
    ["ERROR", "error"],
  ])("traduce el estado %s", async (status, expected) => {
    const tx = await getTransaction(
      { config, fetch: fakeFetch(json(body({ status, finalized_at: null }))) },
      TX_ID,
    );
    expect(tx?.status).toBe(expected);
    expect(tx?.finalizedAt).toBeNull();
  });

  it("devuelve null si Wompi no la encuentra (404)", async () => {
    const fetch = fakeFetch(json({ error: { type: "NOT_FOUND_ERROR" } }, 404));
    expect(await getTransaction({ config, fetch }, TX_ID)).toBeNull();
  });

  it("falla con el código HTTP, sin el cuerpo ni la llave", async () => {
    const fetch = fakeFetch(json({ error: { reason: "detalle prv_test_SECRETA" } }, 401));
    const error = await getTransaction({ config, fetch }, TX_ID).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WompiApiError);
    expect(error).toMatchObject({ httpStatus: 401 });
    expect(String(error)).not.toContain("SECRETA");
  });

  it("rechaza respuestas con estados, montos o forma inesperados, nombrando solo el campo", async () => {
    for (const data of [{ status: "REFUNDED" }, { amount_in_cents: 10.5 }, { reference: undefined }]) {
      const error = await getTransaction({ config, fetch: fakeFetch(json(body(data))) }, TX_ID).catch(
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(WompiApiError);
      expect(String(error)).not.toContain("laura@example.com");
    }
    const notJson = new Response("<html>", { status: 200 });
    await expect(getTransaction({ config, fetch: fakeFetch(notJson) }, TX_ID)).rejects.toThrow(
      WompiApiError,
    );
  });

  it("rechaza que la respuesta sea de otra transacción", async () => {
    const fetch = fakeFetch(json(body({ id: "999-1-1" })));
    await expect(getTransaction({ config, fetch }, TX_ID)).rejects.toThrow(/otra transacción/);
  });

  it("no llama a Wompi con un id que altere la ruta", async () => {
    const fetch = fakeFetch(json(body()));
    for (const id of ["", "../merchants/x", "abc?x=1", "a/b", "a".repeat(101)]) {
      await expect(getTransaction({ config, fetch }, id)).rejects.toThrow(WompiApiError);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("traduce fallos de red y tiempo agotado sin el error original", async () => {
    const network = vi.fn<typeof fetch>(async () => {
      throw new TypeError("fetch failed: Bearer prv_test_SECRETA");
    });
    const error = await getTransaction({ config, fetch: network }, TX_ID).catch((e: unknown) => e);
    expect(String(error)).toMatch(/error de red/);
    expect(String(error)).not.toContain("SECRETA");

    const timeout = vi.fn<typeof fetch>(async () => {
      throw new DOMException("timed out", "TimeoutError");
    });
    await expect(getTransaction({ config, fetch: timeout }, TX_ID)).rejects.toThrow(/tiempo agotado/);
  });
});
