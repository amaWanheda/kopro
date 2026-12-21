import { beforeEach, describe, expect, it, vi } from "vitest";

import { findSessionHome } from "./session-home";

const mocks = vi.hoisted(() => ({ resident: vi.fn(), staff: vi.fn(), log: vi.fn() }));

vi.mock("./resident-session", () => ({ getResidentSession: mocks.resident }));
vi.mock("./staff-session", () => ({ getStaffSession: mocks.staff }));
vi.mock("./login-service", () => ({ logLoginFailure: mocks.log }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.resident.mockResolvedValue(null);
  mocks.staff.mockResolvedValue(null);
});

describe("findSessionHome", () => {
  it("lleva al residente a su portal", async () => {
    mocks.resident.mockResolvedValue({ role: "residente" });
    expect(await findSessionHome()).toBe("/portal");
  });

  it("lleva a la administración al panel", async () => {
    mocks.staff.mockResolvedValue({ role: "admin" });
    expect(await findSessionHome()).toBe("/admin");
  });

  it("sin sesión válida se queda en el ingreso", async () => {
    expect(await findSessionHome()).toBeNull();
  });

  it("si no puede comprobar la sesión, muestra el ingreso y lo registra", async () => {
    mocks.resident.mockRejectedValue(new Error("caída"));
    expect(await findSessionHome()).toBeNull();
    expect(mocks.log).toHaveBeenCalledOnce();
  });
});
