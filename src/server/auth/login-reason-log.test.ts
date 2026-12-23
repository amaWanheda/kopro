import { afterEach, describe, expect, it, vi } from "vitest";

import { ConfigError } from "./env";
import { logStaffLoginReason, reasonForError } from "./login-reason-log";

vi.mock("server-only", () => ({}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("logStaffLoginReason", () => {
  it.each([
    ["credentials", "credenciales"],
    ["locked", "bloqueo"],
    ["inactive", "cuenta inactiva"],
    ["config", "configuración"],
  ] as const)("en desarrollo registra el motivo %s", (reason, text) => {
    vi.stubEnv("NODE_ENV", "development");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    logStaffLoginReason(reason);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]?.[0]).toContain(text);
  });

  it.each(["production", "test"])("en %s no registra nada", (env) => {
    vi.stubEnv("NODE_ENV", env);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    logStaffLoginReason("credentials");
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("reasonForError", () => {
  it("distingue la configuración incompleta de otros errores", () => {
    expect(reasonForError(new ConfigError("APP_URL"))).toBe("config");
    expect(reasonForError(new Error("otro"))).toBe("error");
  });
});
