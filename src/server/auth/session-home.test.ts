import { beforeEach, describe, expect, it, vi } from "vitest";

import { findSessionHome } from "./session-home";

const mocks = vi.hoisted(() => ({ resident: vi.fn(), staff: vi.fn(), log: vi.fn() }));

vi.mock("./resident-session", () => ({ getResidentSessionPendingConsent: mocks.resident }));
vi.mock("./staff-session", () => ({ getStaffSession: mocks.staff }));
vi.mock("./login-service", () => ({ logLoginFailure: mocks.log }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.resident.mockResolvedValue(null);
  mocks.staff.mockResolvedValue(null);
});

describe("findSessionHome", () => {
  it("lleva al residente a su portal", async () => {
    mocks.resident.mockResolvedValue({ role: "residente", dataConsentAccepted: true });
    expect(await findSessionHome()).toBe("/portal");
  });

  it("sin la autorización vigente, lleva al residente a la pantalla de autorización", async () => {
    mocks.resident.mockResolvedValue({ role: "residente", dataConsentAccepted: false });
    expect(await findSessionHome()).toBe("/autorizacion");
    expect(mocks.staff).not.toHaveBeenCalled();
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
