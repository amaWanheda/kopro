import { describe, expect, it } from "vitest";

import { availableMonths, generationMonthOptions, monthRange, monthsUntilOccupied } from "./fee-months";

describe("availableMonths", () => {
  it("excluye los meses que ya tienen cuota ordinaria", () => {
    expect(availableMonths(["2027-02", "2027-03"], "2027-01", 5)).toEqual(["2027-01", "2027-04", "2027-05"]);
  });

  it("acepta los meses ocupados como primer día (`2027-02-01`)", () => {
    expect(availableMonths(["2027-02-01"], "2027-01", 3)).toEqual(["2027-01", "2027-03"]);
  });

  it("ignora los meses ocupados anteriores al inicio o después del horizonte", () => {
    expect(availableMonths(["2026-11", "2027-06"], "2027-01", 3)).toEqual(["2027-01", "2027-02", "2027-03"]);
  });

  it("cruza el cambio de año", () => {
    expect(availableMonths(["2027-01"], "2026-11", 4)).toEqual(["2026-11", "2026-12", "2027-02"]);
  });

  it("sin meses libres en el horizonte devuelve una lista vacía", () => {
    expect(availableMonths(["2026-12", "2027-01", "2027-02"], "2026-12", 3)).toEqual([]);
    expect(availableMonths([], "2026-12", 0)).toEqual([]);
  });
});

describe("monthsUntilOccupied", () => {
  it("en un hueco entre dos meses ocupados llega hasta el mes anterior al siguiente ocupado", () => {
    expect(monthsUntilOccupied(["2027-01", "2027-05"], "2027-02", 24)).toEqual(["2027-02", "2027-03", "2027-04"]);
  });

  it("sin meses ocupados después, llega hasta el límite", () => {
    expect(monthsUntilOccupied(["2026-01"], "2027-01", 3)).toEqual(["2027-01", "2027-02", "2027-03"]);
  });

  it("cruza el cambio de año", () => {
    expect(monthsUntilOccupied(["2027-02-01"], "2026-11", 24)).toEqual(["2026-11", "2026-12", "2027-01"]);
  });

  it("si el mes de inicio está ocupado no hay opciones", () => {
    expect(monthsUntilOccupied(["2027-01"], "2027-01", 24)).toEqual([]);
  });
});

describe("monthRange", () => {
  it("devuelve los meses del rango, ambos incluidos", () => {
    expect(monthRange("2026-11", "2027-02")).toEqual(["2026-11", "2026-12", "2027-01", "2027-02"]);
    expect(monthRange("2027-01", "2027-01")).toEqual(["2027-01"]);
  });

  it("un rango invertido no tiene meses", () => {
    expect(monthRange("2027-02", "2027-01")).toEqual([]);
  });
});

describe("generationMonthOptions", () => {
  const occupied = ["2027-01", "2027-02", "2027-05"];
  const base = { occupied, currentMonth: "2026-12", horizon: 8, maxMonths: 24 };

  it("ordinaria: excluye los meses ocupados en «Desde» y corta «Hasta» antes del siguiente ocupado", () => {
    const { fromOptions, toOptions } = generationMonthOptions({ ...base, kind: "ordinary", from: "2027-03" });
    expect(fromOptions).toEqual(["2026-12", "2027-03", "2027-04", "2027-06", "2027-07"]);
    expect(toOptions).toEqual(["2027-03", "2027-04"]);
  });

  it("extraordinaria: ofrece todos los meses desde el mes en curso, también los que tienen ordinaria", () => {
    const { fromOptions, toOptions } = generationMonthOptions({ ...base, kind: "extraordinary", from: "2027-01" });
    expect(fromOptions).toEqual([
      "2026-12",
      "2027-01",
      "2027-02",
      "2027-03",
      "2027-04",
      "2027-05",
      "2027-06",
      "2027-07",
    ]);
    expect(toOptions).toHaveLength(24);
    expect(toOptions.slice(0, 5)).toEqual(["2027-01", "2027-02", "2027-03", "2027-04", "2027-05"]);
  });

  it("al cambiar de tipo se recalculan: un «Desde» ocupado deja de valer en la ordinaria", () => {
    expect(generationMonthOptions({ ...base, kind: "ordinary", from: "2027-01" }).toOptions).toEqual([]);
    expect(generationMonthOptions({ ...base, kind: "extraordinary", from: "2027-01" }).toOptions).not.toEqual([]);
  });

  it("sin «Desde» no hay opciones de «Hasta»", () => {
    expect(generationMonthOptions({ ...base, kind: "ordinary", from: "" }).toOptions).toEqual([]);
  });
});
