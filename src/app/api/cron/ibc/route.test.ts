import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const syncIbcRates = vi.hoisted(() => vi.fn());
vi.mock("@/server/ibc-sync", () => ({ syncIbcRates }));
vi.mock("@/db/client", () => ({ getDb: () => ({}) }));

import { isAuthorizedCron } from "@/server/cron-auth";

import { GET } from "./route";

const SECRET = "s".repeat(40);
const call = (authorization?: string) =>
  GET(new Request("http://localhost/api/cron/ibc", authorization ? { headers: { authorization } } : {}));

beforeEach(() => {
  syncIbcRates.mockReset();
  syncIbcRates.mockResolvedValue({ status: "ok", recorded: [], mismatched: [], unchanged: [] });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("GET /api/cron/ibc", () => {
  it("sin el secreto se rechaza (401) y no sincroniza", async () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    expect((await call()).status).toBe(401);
    expect((await call(`Bearer ${SECRET}x`)).status).toBe(401);
    expect((await call(SECRET)).status).toBe(401);
    expect(syncIbcRates).not.toHaveBeenCalled();
  });

  it("si CRON_SECRET no está configurado (o es corto), la ruta queda cerrada", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await call("Bearer ")).status).toBe(401);
    expect((await call("Bearer undefined")).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "corto");
    expect((await call("Bearer corto")).status).toBe(401);
    expect(syncIbcRates).not.toHaveBeenCalled();
  });

  it("con el secreto ejecuta la sincronización; si falla la fuente responde 502", async () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    const ok = await call(`Bearer ${SECRET}`);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ status: "ok", recorded: [], mismatched: [], unchanged: [] });
    syncIbcRates.mockResolvedValueOnce({ status: "error", reason: "datos.gov.co respondió 503." });
    expect((await call(`Bearer ${SECRET}`)).status).toBe(502);
    expect(syncIbcRates).toHaveBeenCalledTimes(2);
  });
});

describe("isAuthorizedCron", () => {
  it("compara en tiempo constante con cualquier largo", () => {
    expect(isAuthorizedCron(`Bearer ${SECRET}`, SECRET)).toBe(true);
    expect(isAuthorizedCron("Bearer x", SECRET)).toBe(false);
    expect(isAuthorizedCron(`Bearer ${SECRET}${SECRET}`, SECRET)).toBe(false);
    expect(isAuthorizedCron(null, SECRET)).toBe(false);
    expect(isAuthorizedCron(`Bearer ${SECRET}`, undefined)).toBe(false);
  });
});
