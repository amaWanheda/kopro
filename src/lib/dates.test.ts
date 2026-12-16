import { describe, expect, it } from "vitest";

import { formatDate, formatPeriod } from "./dates";

describe("formatDate", () => {
  it("convierte a la hora de Bogotá (UTC-5)", () => {
    // 1 de enero a las 03:00 UTC sigue siendo 31 de diciembre en Bogotá.
    expect(formatDate(new Date("2027-01-01T03:00:00Z"))).toBe("31 de dic de 2026");
  });

  it("no cambia el día cuando ya es de día en Bogotá", () => {
    expect(formatDate(new Date("2026-12-16T15:00:00Z"))).toBe("16 de dic de 2026");
  });
});

describe("formatPeriod", () => {
  it("muestra el mes con mayúscula inicial", () => {
    expect(formatPeriod(new Date("2026-12-16T15:00:00Z"))).toBe("Diciembre de 2026");
  });

  it("usa la zona horaria de Bogotá en el cambio de mes", () => {
    expect(formatPeriod(new Date("2026-12-01T02:00:00Z"))).toBe("Noviembre de 2026");
  });
});
