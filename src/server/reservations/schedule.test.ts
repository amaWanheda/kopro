import { describe, expect, it } from "vitest";

import {
  bogotaDay,
  bogotaInstant,
  bogotaMinute,
  dayOptions,
  freeIntervals,
  isExpiredPending,
  approvalHold,
  directHold,
  isExpiredHold,
  occupiesSlot,
  paymentDeadline,
  type ReservationContext,
  reservationProblem,
  weekdayOf,
  windowContaining,
  ZONE_UNAVAILABLE,
  type ZoneHours,
  type ZoneRules,
} from "./schedule";

const h = (hh: number, mm = 0) => hh * 60 + mm;

/** Lunes a jueves y sábado de 08:00 a 22:00; viernes de 14:00 a 02:00 (del sábado); domingo cerrado. */
const HOURS: ZoneHours[] = [1, 2, 3, 4, 6].map((weekday) => ({
  weekday,
  opensMinute: h(8),
  closesMinute: h(22),
}));
HOURS.push({ weekday: 5, opensMinute: h(14), closesMinute: h(2) });

const ZONE: ZoneRules = {
  status: "active",
  capacity: 40,
  minDurationMinutes: 60,
  maxDurationMinutes: 240,
  bufferMinutes: 0,
  minAdvanceHours: 0,
  maxAdvanceDays: 30,
  maxFuturePerLot: 2,
  cancelHoursBefore: 24,
  requiresApproval: false,
  allowDelinquent: false,
  price: 0,
};

/** Viernes 18/12/2026, 10:00 a. m. en Bogotá. */
const NOW = bogotaInstant("2026-12-18", h(10));

const at = (day: string, hh: number, mm = 0) => bogotaInstant(day, h(hh, mm));

function ctx(
  over: Omit<Partial<ReservationContext>, "zone"> & {
    zone?: Partial<ZoneRules>;
  } = {},
): ReservationContext {
  const { zone, ...rest } = over;
  return {
    zone: { ...ZONE, ...zone },
    hours: HOURS,
    now: NOW,
    occupied: [],
    closures: [],
    lotFutureCount: 0,
    ...rest,
  };
}

const ask = (start: Date, end: Date, attendees = 10) => ({
  start,
  end,
  attendees,
});

describe("hora de Bogotá", () => {
  it("convierte día y minutos a UTC (UTC-5) y de vuelta", () => {
    expect(bogotaInstant("2026-12-18", h(10)).toISOString()).toBe(
      "2026-12-18T15:00:00.000Z",
    );
    // Las 21:00 de Bogotá ya son el día siguiente en UTC.
    const late = bogotaInstant("2026-12-31", h(21));
    expect(late.toISOString()).toBe("2027-01-01T02:00:00.000Z");
    expect(bogotaDay(late)).toBe("2026-12-31");
    expect(bogotaMinute(late)).toBe(h(21));
    expect(weekdayOf("2026-12-18")).toBe(5);
    expect(weekdayOf("2026-12-20")).toBe(0);
  });
});

describe("horario de la zona", () => {
  it("horario normal: dentro sí, fuera no", () => {
    expect(
      reservationProblem(
        ask(at("2026-12-19", 10), at("2026-12-19", 12)),
        ctx(),
      ),
    ).toBeNull();
    expect(
      reservationProblem(ask(at("2026-12-19", 7), at("2026-12-19", 9)), ctx()),
    ).toBe("La zona no está abierta en ese horario.");
    expect(
      reservationProblem(
        ask(at("2026-12-19", 21), at("2026-12-19", 23)),
        ctx(),
      ),
    ).toBe("La zona no está abierta en ese horario.");
  });

  it("cierre al día siguiente: el viernes de 14:00 a 02:00 del sábado", () => {
    expect(
      reservationProblem(ask(at("2026-12-25", 23), at("2026-12-26", 1)), ctx()),
    ).toBeNull();
    // Empieza el sábado de madrugada, aún dentro del tramo del viernes.
    expect(
      reservationProblem(
        ask(at("2026-12-26", 0, 30), at("2026-12-26", 2)),
        ctx(),
      ),
    ).toBeNull();
    expect(
      reservationProblem(ask(at("2026-12-26", 1), at("2026-12-26", 3)), ctx()),
    ).toBe("La zona no está abierta en ese horario.");
    expect(
      windowContaining(at("2026-12-26", 1), at("2026-12-26", 2), HOURS),
    ).toEqual({ start: at("2026-12-25", 14), end: at("2026-12-26", 2) });
    // El viernes antes de abrir, no.
    expect(
      reservationProblem(
        ask(at("2026-12-25", 12), at("2026-12-25", 14)),
        ctx(),
      ),
    ).toBe("La zona no está abierta en ese horario.");
  });

  it("día cerrado", () => {
    expect(
      reservationProblem(
        ask(at("2026-12-20", 10), at("2026-12-20", 12)),
        ctx(),
      ),
    ).toBe("La zona no está abierta en ese horario.");
    expect(dayOptions("2026-12-20", ctx())).toEqual([]);
  });
});

describe("condiciones de la zona", () => {
  it("duración mínima y máxima", () => {
    expect(
      reservationProblem(
        ask(at("2026-12-19", 10), at("2026-12-19", 10, 30)),
        ctx(),
      ),
    ).toBe("La reserva debe durar al menos 1 hora.");
    expect(
      reservationProblem(
        ask(at("2026-12-19", 10), at("2026-12-19", 15)),
        ctx(),
      ),
    ).toBe("La reserva puede durar máximo 4 horas.");
    expect(
      reservationProblem(
        ask(at("2026-12-19", 10), at("2026-12-19", 14)),
        ctx(),
      ),
    ).toBeNull();
    expect(
      reservationProblem(
        ask(at("2026-12-19", 10), at("2026-12-19", 10)),
        ctx(),
      ),
    ).toBe("La hora de fin debe ser posterior a la de inicio.");
  });

  it("anticipación mínima y máxima", () => {
    const zone = { minAdvanceHours: 24, maxAdvanceDays: 10 };
    expect(
      reservationProblem(
        ask(at("2026-12-18", 14), at("2026-12-18", 16)),
        ctx({ zone }),
      ),
    ).toBe("Debes reservar con al menos 24 horas de anticipación.");
    expect(
      reservationProblem(
        ask(at("2026-12-19", 10), at("2026-12-19", 12)),
        ctx({ zone }),
      ),
    ).toBeNull();
    expect(
      reservationProblem(
        ask(at("2026-12-28", 10), at("2026-12-28", 12)),
        ctx({ zone }),
      ),
    ).toBeNull();
    expect(
      reservationProblem(
        ask(at("2026-12-29", 10), at("2026-12-29", 12)),
        ctx({ zone }),
      ),
    ).toBe("Solo se puede reservar con máximo 10 días de anticipación.");
    // Sin anticipación mínima, lo que ya empezó tampoco.
    expect(
      reservationProblem(ask(at("2026-12-18", 9), at("2026-12-18", 11)), ctx()),
    ).toBe("Ese horario ya pasó.");
  });

  it("máximo de reservas futuras por lote", () => {
    const slot = ask(at("2026-12-19", 10), at("2026-12-19", 12));
    expect(reservationProblem(slot, ctx({ lotFutureCount: 1 }))).toBeNull();
    expect(reservationProblem(slot, ctx({ lotFutureCount: 2 }))).toBe(
      "Tu lote ya tiene 2 reservas futuras en esta zona, el máximo permitido.",
    );
  });

  it("capacidad de personas", () => {
    expect(
      reservationProblem(
        ask(at("2026-12-19", 10), at("2026-12-19", 12), 41),
        ctx(),
      ),
    ).toBe("La zona admite máximo 40 personas.");
    expect(
      reservationProblem(
        ask(at("2026-12-19", 10), at("2026-12-19", 12), 40),
        ctx(),
      ),
    ).toBeNull();
  });

  it("zona inactiva: rechazada; zona con costo: se puede reservar (se paga)", () => {
    const slot = ask(at("2026-12-19", 10), at("2026-12-19", 12));
    expect(
      reservationProblem(slot, ctx({ zone: { status: "inactive" } })),
    ).toBe(ZONE_UNAVAILABLE);
    expect(
      reservationProblem(slot, ctx({ zone: { price: 50_000 } })),
    ).toBeNull();
    expect(dayOptions("2026-12-19", ctx({ zone: { price: 50_000 } }))).toEqual(
      dayOptions("2026-12-19", ctx()),
    );
  });
});

describe("cruces", () => {
  const existing = {
    start: at("2026-12-19", 10),
    end: at("2026-12-19", 12),
    bufferMinutes: 0,
  };

  it("reservas seguidas, sin tiempo libre, no se cruzan", () => {
    expect(
      reservationProblem(
        ask(at("2026-12-19", 12), at("2026-12-19", 14)),
        ctx({ occupied: [existing] }),
      ),
    ).toBeNull();
    expect(
      reservationProblem(
        ask(at("2026-12-19", 8), at("2026-12-19", 10)),
        ctx({ occupied: [existing] }),
      ),
    ).toBeNull();
    expect(
      reservationProblem(
        ask(at("2026-12-19", 11), at("2026-12-19", 13)),
        ctx({ occupied: [existing] }),
      ),
    ).toBe("Ese horario ya está ocupado.");
  });

  it("tiempo libre entre reservas: el de la que ya existe y el de la nueva", () => {
    const cleaned = { ...existing, bufferMinutes: 60 };
    expect(
      reservationProblem(
        ask(at("2026-12-19", 12, 30), at("2026-12-19", 14)),
        ctx({ occupied: [cleaned] }),
      ),
    ).toBe("Ese horario ya está ocupado.");
    expect(
      reservationProblem(
        ask(at("2026-12-19", 13), at("2026-12-19", 15)),
        ctx({ occupied: [cleaned] }),
      ),
    ).toBeNull();
    // La nueva deja su propio tiempo libre antes de la siguiente.
    expect(
      reservationProblem(
        ask(at("2026-12-19", 8), at("2026-12-19", 9, 30)),
        ctx({ zone: { bufferMinutes: 60 }, occupied: [existing] }),
      ),
    ).toBe("Ese horario ya está ocupado.");
    expect(
      reservationProblem(
        ask(at("2026-12-19", 8), at("2026-12-19", 9)),
        ctx({ zone: { bufferMinutes: 60 }, occupied: [existing] }),
      ),
    ).toBeNull();
  });

  it("cierre por mantenimiento", () => {
    const closure = { start: at("2026-12-19", 14), end: at("2026-12-19", 18) };
    expect(
      reservationProblem(
        ask(at("2026-12-19", 13), at("2026-12-19", 15)),
        ctx({ closures: [closure] }),
      ),
    ).toBe("La zona está cerrada por mantenimiento en ese horario.");
    expect(
      reservationProblem(
        ask(at("2026-12-19", 18), at("2026-12-19", 20)),
        ctx({ closures: [closure] }),
      ),
    ).toBeNull();
  });

  it("los horarios del portal saltan lo ocupado y lo cerrado", () => {
    const options = dayOptions(
      "2026-12-19",
      ctx({
        occupied: [existing],
        closures: [{ start: at("2026-12-19", 14), end: at("2026-12-19", 22) }],
      }),
    );
    expect(options.map((o) => bogotaMinute(o.start) / 60)).toEqual([
      8, 8.5, 9, 12, 12.5, 13,
    ]);
    expect(options[0]?.durations).toEqual([60, 90, 120]);
    expect(options[2]?.durations).toEqual([60]);
    expect(options[5]?.durations).toEqual([60]);
    expect(
      freeIntervals({ start: at("2026-12-19", 8), end: at("2026-12-19", 22) }, [
        existing,
      ]),
    ).toEqual([
      { start: at("2026-12-19", 8), end: at("2026-12-19", 10) },
      { start: at("2026-12-19", 12), end: at("2026-12-19", 22) },
    ]);
  });
});

describe("pendientes", () => {
  it("una pendiente ocupa hasta su inicio; después queda vencida y no cuenta", () => {
    const start = at("2026-12-19", 10);
    expect(occupiesSlot("pending", start, null, NOW)).toBe(true);
    expect(isExpiredPending("pending", start, NOW)).toBe(false);
    expect(occupiesSlot("pending", start, null, start)).toBe(false);
    expect(isExpiredPending("pending", start, start)).toBe(true);
    expect(occupiesSlot("confirmed", start, null, start)).toBe(true);
    expect(occupiesSlot("cancelled", start, null, NOW)).toBe(false);
  });
});

describe("apartado mientras se paga", () => {
  const MIN = 60_000;
  const start = at("2026-12-19", 10);

  it("ocupa hasta hold_until, sin tarea en segundo plano; después queda vencida por falta de pago", () => {
    const hold = new Date(NOW.getTime() + 40 * MIN);
    expect(occupiesSlot("awaiting_payment", start, hold, NOW)).toBe(true);
    expect(isExpiredHold("awaiting_payment", hold, NOW)).toBe(false);
    expect(occupiesSlot("awaiting_payment", start, hold, hold)).toBe(false);
    expect(isExpiredHold("awaiting_payment", hold, hold)).toBe(true);
    expect(isExpiredHold("confirmed", hold, hold)).toBe(false);
  });

  it("sin aprobación: el intento vence con el checkout y el apartado 10 minutos después", () => {
    const hold = directHold(NOW, start, 30);
    expect(hold).toEqual({
      intentExpiresAt: new Date(NOW.getTime() + 30 * MIN),
      holdUntil: new Date(NOW.getTime() + 40 * MIN),
    });
  });

  it("sin aprobación y muy cerca del inicio: nada pasa del inicio, y con menos de 5 minutos no se abre el pago", () => {
    const soon = new Date(NOW.getTime() + 20 * MIN);
    expect(directHold(NOW, soon, 30)).toEqual({
      intentExpiresAt: soon,
      holdUntil: soon,
    });
    expect(directHold(NOW, new Date(NOW.getTime() + 4 * MIN), 30)).toBeNull();
  });

  it("un reintento no alarga el apartado: el intento vence con él si queda menos que el checkout", () => {
    const hold = new Date(NOW.getTime() + 12 * MIN);
    expect(paymentDeadline(NOW, hold, 30)).toEqual(hold);
    expect(
      paymentDeadline(NOW, new Date(NOW.getTime() + 60 * MIN), 30),
    ).toEqual(new Date(NOW.getTime() + 30 * MIN));
    expect(
      paymentDeadline(NOW, new Date(NOW.getTime() + 4 * MIN), 30),
    ).toBeNull();
  });

  it("con aprobación: 24 horas para pagar, nunca más allá del inicio", () => {
    const later = at("2026-12-25", 10);
    expect(approvalHold(NOW, later)).toEqual(
      new Date(NOW.getTime() + 24 * 60 * MIN),
    );
    expect(approvalHold(NOW, start)).toEqual(start);
  });
});
