import { describe, expect, it } from "vitest";

import { paymentFiltersToParams, resolvePaymentFilters } from "./payment-filters";

const NOW = new Date("2026-12-24T15:00:00Z");

describe("resolvePaymentFilters", () => {
  it("sin filtros en la URL usa el mes en curso de Bogotá hasta hoy", () => {
    const { filters, defaulted } = resolvePaymentFilters({}, NOW);
    expect(defaulted).toBe(true);
    expect(filters).toMatchObject({ from: "2026-12-01", to: "2026-12-24" });
  });

  it("la página sola no es un filtro", () => {
    expect(resolvePaymentFilters({ page: "2" }, NOW).defaulted).toBe(true);
  });

  it("respeta un filtro que ya trae la URL y no añade el mes", () => {
    const { filters, defaulted } = resolvePaymentFilters({ q: "4-12" }, NOW);
    expect(defaulted).toBe(false);
    expect(filters.q).toBe("4-12");
    expect([filters.from, filters.to]).toEqual([undefined, undefined]);
  });

  it("fechas vacías: sin límite de fechas", () => {
    const { filters, defaulted } = resolvePaymentFilters({ from: "", to: "" }, NOW);
    expect(defaulted).toBe(false);
    expect([filters.from, filters.to]).toEqual([undefined, undefined]);
  });

  it("respeta otro rango de fechas", () => {
    const { filters } = resolvePaymentFilters({ from: "2026-11-01", to: "2026-11-30" }, NOW);
    expect(filters).toMatchObject({ from: "2026-11-01", to: "2026-11-30" });
  });
});

describe("paymentFiltersToParams", () => {
  it("mantiene las fechas vacías para que la exportación no aplique el mes en curso", () => {
    const { filters } = resolvePaymentFilters({ from: "", to: "", status: "applied" }, NOW);
    const params = paymentFiltersToParams(filters);
    expect(params.toString()).toBe("from=&to=&status=applied");
    const again = resolvePaymentFilters(Object.fromEntries(params), NOW);
    expect(again.defaulted).toBe(false);
    expect([again.filters.from, again.filters.to]).toEqual([undefined, undefined]);
  });

  it("lleva el rango por defecto a la URL", () => {
    expect(paymentFiltersToParams(resolvePaymentFilters({}, NOW).filters).toString()).toBe("from=2026-12-01&to=2026-12-24");
  });
});
