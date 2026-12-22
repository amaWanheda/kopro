import { describe, expect, it } from "vitest";

import { FORBIDDEN_DIGEST, isForbiddenError } from "./forbidden";

describe("isForbiddenError", () => {
  it("reconoce el error por su digest, aunque Next borre el mensaje", () => {
    expect(isForbiddenError(Object.assign(new Error("oculto"), { digest: FORBIDDEN_DIGEST }))).toBe(true);
  });

  it("cualquier otro error es un error genérico", () => {
    expect(isForbiddenError(Object.assign(new Error("x"), { digest: "123456" }))).toBe(false);
    expect(isForbiddenError(new Error("No tienes permiso para esta acción."))).toBe(false);
    expect(isForbiddenError({ digest: FORBIDDEN_DIGEST })).toBe(false);
    expect(isForbiddenError(null)).toBe(false);
  });
});
