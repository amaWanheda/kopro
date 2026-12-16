import "server-only";

/**
 * DATOS DE DEMOSTRACIÓN para construir la interfaz.
 * Reemplazar por consultas con Drizzle que filtren SIEMPRE por el
 * `conjuntoId` de la sesión. Todos los montos son enteros en COP.
 */

import type { PaymentStatus } from "@/components/payments/payment-status-badge";

export type PaymentRow = {
  id: string;
  reference: string;
  unit: string;
  resident: string;
  amount: number;
  bank: string;
  status: PaymentStatus;
  paidAt: string;
};

const BANKS = [
  "Bancolombia",
  "Davivienda",
  "Banco de Bogotá",
  "BBVA",
  "Nequi",
  "Banco Caja Social",
] as const;

const NAMES = [
  "Andrés M.",
  "Paula R.",
  "Camilo G.",
  "Natalia S.",
  "Julián P.",
  "Valentina C.",
  "Santiago L.",
  "Daniela H.",
  "Felipe O.",
  "Mariana V.",
] as const;

const STATUSES: readonly PaymentStatus[] = [
  "aprobado",
  "aprobado",
  "aprobado",
  "aprobado",
  "pendiente",
  "aprobado",
  "rechazado",
];

/** Generador determinista para que el SSR y las pruebas sean estables. */
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1_103_515_245 + 12_345) % 2_147_483_648;
    return s / 2_147_483_648;
  };
}

function buildPayments(count: number): PaymentRow[] {
  const rand = seeded(42);
  const base = Date.UTC(2026, 11, 16, 20, 0, 0);
  return Array.from({ length: count }, (_, i) => {
    const tower = 1 + Math.floor(rand() * 12);
    const floor = 1 + Math.floor(rand() * 15);
    const apt = floor * 100 + 1 + Math.floor(rand() * 4);
    const fee = [285_000, 312_000, 348_000, 395_000][Math.floor(rand() * 4)] ?? 285_000;
    const paidAt = new Date(base - i * 3_600_000 * (2 + Math.floor(rand() * 9)));
    return {
      id: `pay_${String(i + 1).padStart(4, "0")}`,
      reference: `KP-${(2_612_000 + count - i).toString()}`,
      unit: `Torre ${tower} · Apto ${apt}`,
      resident: NAMES[i % NAMES.length] ?? "Residente",
      amount: fee,
      bank: BANKS[Math.floor(rand() * BANKS.length)] ?? "Bancolombia",
      status: STATUSES[i % STATUSES.length] ?? "aprobado",
      paidAt: paidAt.toISOString(),
    };
  });
}

export const demoPayments: readonly PaymentRow[] = buildPayments(64);

export const demoDashboard = {
  totalUnits: 1800,
  unitsUpToDate: 1342,
  collectedThisMonth: 412_380_000,
  expectedThisMonth: 598_500_000,
  overdueBalance: 186_240_000,
  paymentsToday: 47,
  monthly: [
    { month: "Jul", amount: 498_200_000 },
    { month: "Ago", amount: 512_900_000 },
    { month: "Sep", amount: 505_400_000 },
    { month: "Oct", amount: 531_700_000 },
    { month: "Nov", amount: 544_100_000 },
    { month: "Dic", amount: 412_380_000 },
  ],
} as const;

export type ResidentCharge = {
  id: string;
  concept: string;
  period: string;
  amount: number;
};

export const demoResident = {
  unit: "Torre 4 · Apto 802",
  dueDate: "2026-12-20T17:00:00Z",
  charges: [
    { id: "c1", concept: "Cuota de administración", period: "Diciembre de 2026", amount: 348_000 },
    { id: "c2", concept: "Parqueadero de visitantes", period: "Diciembre de 2026", amount: 25_000 },
  ] satisfies ResidentCharge[],
  history: [
    { id: "h1", reference: "KP-2611873", concept: "Administración noviembre", amount: 348_000, paidAt: "2026-11-08T14:22:00Z" },
    { id: "h2", reference: "KP-2610544", concept: "Administración octubre", amount: 348_000, paidAt: "2026-10-05T19:03:00Z" },
    { id: "h3", reference: "KP-2609120", concept: "Administración septiembre", amount: 335_000, paidAt: "2026-09-09T12:47:00Z" },
    { id: "h4", reference: "KP-2608002", concept: "Administración agosto", amount: 335_000, paidAt: "2026-08-04T16:15:00Z" },
  ],
};
