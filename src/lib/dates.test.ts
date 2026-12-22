import { describe, expect, it } from "vitest";

import { bogotaYear, formatDate, formatDay, formatPeriod, formatPeriodDay, formatDateTime, parseUtcDateTime } from "./dates";

describe("formatDate", () => {
  it("convierte a la hora de Bogotá (UTC-5)", () => {
    // 1 de enero a las 03:00 UTC sigue siendo 31 de diciembre en Bogotá.
    expect(formatDate(new Date("2027-01-01T03:00:00Z"))).toBe("31 de dic de 2026");
  });

  it("no cambia el día cuando ya es de día en Bogotá", () => {
    expect(formatDate(new Date("2026-12-16T15:00:00Z"))).toBe("16 de dic de 2026");
  });
});

describe("bogotaYear", () => {
  it("cambia de año a medianoche en Bogotá, no en UTC", () => {
    expect(bogotaYear(new Date("2027-01-01T04:59:59Z"))).toBe(2026);
    expect(bogotaYear(new Date("2027-01-01T05:00:00Z"))).toBe(2027);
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

describe("formatPeriodDay y formatDay", () => {
  it("no corren el día por la zona horaria de Bogotá", () => {
    expect(formatPeriodDay("2026-12-01")).toBe("Diciembre de 2026");
    expect(formatPeriodDay("2027-01-01")).toBe("Enero de 2027");
    expect(formatDay("2026-12-01")).toBe("1 de dic de 2026");
  });

  it("rechaza lo que no es un día", () => {
    expect(() => formatDay("2026-12-01T00:00:00Z")).toThrow(RangeError);
    expect(() => formatPeriodDay("")).toThrow(RangeError);
  });
});

describe("formatDateTime", () => {
  it("fecha y hora en Colombia (UTC−5)", () => {
    expect(formatDateTime(new Date("2026-12-18T15:30:00Z"))).toBe("18 de dic de 2026, 10:30 a. m.");
    // 2 a. m. UTC del 1 de enero aún es 31 de diciembre en Bogotá.
    expect(formatDateTime(new Date("2027-01-01T02:05:00Z"))).toBe("31 de dic de 2026, 9:05 p. m.");
  });
});

describe("parseUtcDateTime", () => {
  it("lee el texto DATETIME de MariaDB como UTC, sin importar la zona del servidor", () => {
    expect(parseUtcDateTime("2026-12-18 04:30:00.000").toISOString()).toBe("2026-12-18T04:30:00.000Z");
    expect(parseUtcDateTime("2026-12-18 04:30:00").toISOString()).toBe("2026-12-18T04:30:00.000Z");
    expect(parseUtcDateTime("2026-12-31T23:59:59.999").toISOString()).toBe("2026-12-31T23:59:59.999Z");
  });

  it("devuelve igual un Date que ya viene convertido", () => {
    const date = new Date("2026-12-18T04:30:00.000Z");
    expect(parseUtcDateTime(date)).toBe(date);
  });

  it("rechaza textos que no son DATETIME o fechas imposibles", () => {
    expect(() => parseUtcDateTime("2026-12-18T04:30:00-05:00")).toThrow(RangeError);
    expect(() => parseUtcDateTime("18/12/2026")).toThrow(RangeError);
    expect(() => parseUtcDateTime("2026-13-01 00:00:00")).toThrow(RangeError);
  });
});
