import { z } from "zod";

import { MAX_COP_FOR_CENTS } from "@/lib/money";

/** Medios de una devolución de saldo a favor (mismos valores que `lot_credit_movements.refund_method`). */
export const REFUND_METHODS = ["bank_transfer", "other"] as const;

/** Importe en pesos, entero positivo, con o sin puntos de miles (`150.000` o `150000`). */
const pesos = z
  .string("Escribe el valor en pesos.")
  .trim()
  .min(1, { message: "Escribe el valor en pesos.", abort: true })
  .transform((v, ctx) => {
    if (!/^(\d{1,3}(\.\d{3})+|\d+)$/.test(v)) {
      ctx.addIssue({ code: "custom", message: "Escribe el valor en pesos, sin decimales (p. ej. 150.000)." });
      return z.NEVER;
    }
    const amount = Number(v.replaceAll(".", ""));
    if (amount <= 0) {
      ctx.addIssue({ code: "custom", message: "El valor debe ser mayor que cero." });
      return z.NEVER;
    }
    if (amount > MAX_COP_FOR_CENTS) {
      ctx.addIssue({ code: "custom", message: "El valor es demasiado alto." });
      return z.NEVER;
    }
    return amount;
  });

const wholePesos = z.coerce.number().int().min(0).max(MAX_COP_FOR_CENTS);

const reasonText = (missing: string) =>
  z.string(missing).trim().min(1, missing).max(300, "No puede pasar de 300 caracteres.");

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Vista previa de aplicar un saldo a favor a las cuotas. El lote y el saldo se validan contra el proyecto de la sesión. */
export const creditApplicationPreviewSchema = z.object({
  lotId: z.uuid("El lote no es válido."),
  creditId: z.uuid("El saldo a favor no es válido."),
  amount: pesos,
});

export type CreditApplicationPreviewInput = z.infer<typeof creditApplicationPreviewSchema>;

/**
 * Aplicación confirmada: lleva lo que mostró la vista previa (mora y capital
 * por cuota). Si el servidor ya no calcula lo mismo, no aplica nada.
 */
export const creditApplicationSchema = creditApplicationPreviewSchema.extend({
  expected: z
    .array(z.object({ feeId: z.uuid(), interest: wholePesos, capital: wholePesos }))
    .min(1)
    .max(500),
});

export type CreditApplicationInput = z.infer<typeof creditApplicationSchema>;

/**
 * Devolución ya hecha por fuera de Kopro: fecha, medio, referencia y nota
 * opcional. Nunca números de cuenta. `expectedAvailable` es lo disponible que
 * vio la administración: si cambió, no se registra.
 */
export const creditRefundSchema = z.object({
  lotId: z.uuid("El lote no es válido."),
  creditId: z.uuid("El saldo a favor no es válido."),
  amount: pesos,
  refundedOn: z
    .string("Escribe la fecha de la devolución.")
    .regex(DAY, "Escribe la fecha de la devolución.")
    .refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d), "La fecha no es válida."),
  method: z.enum(REFUND_METHODS, "Elige el medio de la devolución."),
  reference: z
    .string("Escribe la referencia de la devolución.")
    .trim()
    .min(1, "Escribe la referencia de la devolución.")
    .max(100, "La referencia no puede pasar de 100 caracteres."),
  note: z
    .string()
    .trim()
    .max(300, "La nota no puede pasar de 300 caracteres.")
    .optional()
    .transform((v) => (v ? v : undefined)),
  expectedAvailable: wholePesos,
});

export type CreditRefundInput = z.infer<typeof creditRefundSchema>;

/** Anulación de una aplicación o una devolución, con motivo. */
export const creditCancellationSchema = z.object({
  lotId: z.uuid("El lote no es válido."),
  movementId: z.uuid("El movimiento no es válido."),
  reason: reasonText("Escribe el motivo de la anulación."),
});

export type CreditCancellationInput = z.infer<typeof creditCancellationSchema>;
