import { describe, expect, it } from "vitest";

import { feeLabel } from "./fee-label";

describe("feeLabel", () => {
  it.each([
    ["ordinary", "Cuota ordinaria · diciembre de 2026"],
    ["extraordinary", "Cuota extraordinaria · diciembre de 2026"],
    ["fine", "Multa · diciembre de 2026"],
  ] as const)("%s", (kind, label) => {
    expect(feeLabel({ kind, period: "2026-12-01" })).toBe(label);
  });
});
