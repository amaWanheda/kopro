import { afterEach, describe, expect, it, vi } from "vitest";

import { loadJobsConfig } from "./env";

/** Llaves FICTICIAS. */
const KEYS = { INNGEST_EVENT_KEY: "evt-prueba-0123456789abcdef", INNGEST_SIGNING_KEY: "signkey-prod-0123456789abcdef" };

afterEach(() => {
  vi.restoreAllMocks();
});

describe("configuración de Inngest", () => {
  it("en desarrollo (y en los scripts sin NODE_ENV) usa el Dev Server, sin llaves", () => {
    expect(loadJobsConfig({ NODE_ENV: "development" })).toEqual({ enabled: true, mode: "dev" });
    expect(loadJobsConfig({})).toEqual({ enabled: true, mode: "dev" });
  });

  it("con NODE_ENV=production y sin llaves (app de pruebas en Vercel) queda desactivada, sin error", () => {
    expect(loadJobsConfig({ NODE_ENV: "production" })).toEqual({
      enabled: false,
      problems: ["INNGEST_EVENT_KEY", "INNGEST_SIGNING_KEY"],
    });
    expect(loadJobsConfig({ NODE_ENV: "production", INNGEST_EVENT_KEY: "", INNGEST_SIGNING_KEY: " " })).toMatchObject({ enabled: false });
  });

  it("con las llaves usa Inngest Cloud; una llave inválida la desactiva y se nombra sin su valor", () => {
    expect(loadJobsConfig({ NODE_ENV: "production", ...KEYS })).toEqual({
      enabled: true,
      mode: "cloud",
      eventKey: KEYS.INNGEST_EVENT_KEY,
      signingKey: KEYS.INNGEST_SIGNING_KEY,
    });
    const invalid = loadJobsConfig({ NODE_ENV: "production", ...KEYS, INNGEST_SIGNING_KEY: "secreto-mal-puesto" });
    expect(invalid).toEqual({ enabled: false, problems: ["INNGEST_SIGNING_KEY"] });
    expect(JSON.stringify(invalid)).not.toContain("secreto-mal-puesto");
  });

  it("en las pruebas (NODE_ENV=test) está desactivada salvo que se pasen las llaves", () => {
    expect(loadJobsConfig({ NODE_ENV: "test" })).toMatchObject({ enabled: false });
  });
});
