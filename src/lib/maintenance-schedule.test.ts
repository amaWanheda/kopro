import { describe, expect, it } from "vitest";

import { frequencyLabel } from "@/config/maintenance";
import { toBogotaDay } from "@/lib/dates";

import { firstOnOrAfter, minIntervalDays, occurrence, planDue, resumeOn, type Schedule, upcomingDates } from "./maintenance-schedule";

const daily = (startOn: string, every = 1): Schedule => ({ startOn, every, unit: "day" });
const weekly = (startOn: string, every = 1): Schedule => ({ startOn, every, unit: "week" });
const monthly = (startOn: string, every = 1): Schedule => ({ startOn, every, unit: "month" });

describe("fechas de un plan", () => {
  it("cada N días y semanas, desde la primera fecha", () => {
    expect(upcomingDates(daily("2026-12-01", 3), "2026-12-01", 4)).toEqual(["2026-12-01", "2026-12-04", "2026-12-07", "2026-12-10"]);
    expect(upcomingDates(weekly("2026-12-01", 2), "2026-12-02", 3)).toEqual(["2026-12-15", "2026-12-29", "2027-01-12"]);
  });

  it("cada N meses conserva el día", () => {
    expect(upcomingDates(monthly("2026-10-15", 3), "2026-10-15", 4)).toEqual(["2026-10-15", "2027-01-15", "2027-04-15", "2027-07-15"]);
  });

  it("el día 31 cae el último día de los meses cortos y vuelve al 31 en los demás", () => {
    expect(upcomingDates(monthly("2027-01-31"), "2027-01-01", 6)).toEqual([
      "2027-01-31",
      "2027-02-28",
      "2027-03-31",
      "2027-04-30",
      "2027-05-31",
      "2027-06-30",
    ]);
  });

  it("febrero en año bisiesto", () => {
    expect(occurrence(monthly("2027-12-30"), 2)).toBe("2028-02-29");
    expect(occurrence(monthly("2027-12-31"), 14)).toBe("2029-02-28");
    // 29 de febrero, cada año (12 meses): en los no bisiestos cae el 28 y vuelve al 29.
    expect(upcomingDates(monthly("2028-02-29", 12), "2028-01-01", 5)).toEqual([
      "2028-02-29",
      "2029-02-28",
      "2030-02-28",
      "2031-02-28",
      "2032-02-29",
    ]);
    expect(upcomingDates(daily("2028-02-27"), "2028-02-28", 3)).toEqual(["2028-02-28", "2028-02-29", "2028-03-01"]);
  });

  it("cambio de año", () => {
    expect(upcomingDates(weekly("2026-12-24"), "2026-12-25", 2)).toEqual(["2026-12-31", "2027-01-07"]);
    expect(upcomingDates(monthly("2026-11-30", 2), "2026-12-01", 2)).toEqual(["2027-01-30", "2027-03-30"]);
  });

  it("la primera fecha del plan en o después de un día", () => {
    expect(firstOnOrAfter(monthly("2027-01-31"), "2027-02-28")).toBe("2027-02-28");
    expect(firstOnOrAfter(monthly("2027-01-31"), "2027-03-01")).toBe("2027-03-31");
    expect(firstOnOrAfter(monthly("2027-01-31"), "2026-05-01")).toBe("2027-01-31");
    expect(firstOnOrAfter(daily("2026-12-01", 7), "2026-12-08")).toBe("2026-12-08");
    expect(firstOnOrAfter(daily("2026-12-01", 7), "2026-12-09")).toBe("2026-12-15");
  });

  it("frecuencia en palabras", () => {
    expect(frequencyLabel(3, "month")).toBe("Cada 3 meses");
    expect(frequencyLabel(1, "week")).toBe("Cada semana");
    expect(frequencyLabel(1, "day")).toBe("Cada día");
    expect(frequencyLabel(15, "day")).toBe("Cada 15 días");
  });

  it("la antelación debe ser menor que la frecuencia (un mes cuenta como 28 días)", () => {
    expect(minIntervalDays(1, "day")).toBe(1);
    expect(minIntervalDays(2, "week")).toBe(14);
    expect(minIntervalDays(1, "month")).toBe(28);
  });
});

describe("qué orden toca crear hoy", () => {
  const plan = monthly("2027-01-10");

  it("nada antes de la fecha; la del día cuando llega", () => {
    expect(planDue(plan, 0, "2027-01-10", "2027-01-09")).toBeNull();
    expect(planDue(plan, 0, "2027-01-10", "2027-01-10")).toEqual({ dueOn: "2027-01-10", nextOn: "2027-02-10" });
  });

  it("con antelación, la orden se crea N días antes", () => {
    expect(planDue(plan, 5, "2027-01-10", "2027-01-04")).toBeNull();
    expect(planDue(plan, 5, "2027-01-10", "2027-01-05")).toEqual({ dueOn: "2027-01-10", nextOn: "2027-02-10" });
    // Atendida: nada hasta la ventana de la siguiente.
    expect(planDue(plan, 5, "2027-02-10", "2027-01-20")).toBeNull();
    expect(planDue(plan, 5, "2027-02-10", "2027-02-05")).toEqual({ dueOn: "2027-02-10", nextOn: "2027-03-10" });
  });

  it("parada varios días: solo la fecha más reciente que tocaba, nunca una por cada fecha perdida", () => {
    const daysPlan = daily("2027-01-01", 2);
    expect(planDue(daysPlan, 0, "2027-01-01", "2027-01-10")).toEqual({ dueOn: "2027-01-09", nextOn: "2027-01-11" });
    expect(planDue(plan, 0, "2027-01-10", "2027-05-20")).toEqual({ dueOn: "2027-05-10", nextOn: "2027-06-10" });
  });

  it("usa el día de Bogotá: a las 11:59 p. m. aún no toca la del día siguiente", () => {
    const before = toBogotaDay(new Date("2027-01-10T04:59:59Z"));
    const at = toBogotaDay(new Date("2027-01-10T05:00:00Z"));
    expect(before).toBe("2027-01-09");
    expect(planDue(plan, 0, "2027-01-10", before)).toBeNull();
    expect(planDue(plan, 0, "2027-01-10", at)?.dueOn).toBe("2027-01-10");
  });

  it("al reanudar o cerrar la orden abierta sigue con la próxima fecha futura, sin recuperar las pasadas", () => {
    expect(resumeOn(plan, "2027-03-15", "2027-02-10")).toBe("2027-04-10");
    // Una fecha de hoy ya no es futura: la siguiente.
    expect(resumeOn(plan, "2027-04-10", "2027-02-10")).toBe("2027-05-10");
    // Nunca antes de la que ya estaba pendiente.
    expect(resumeOn(plan, "2027-01-01", "2027-03-10")).toBe("2027-03-10");
  });
});
