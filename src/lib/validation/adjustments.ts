import { z } from "zod";

import { MAX_COP_FOR_CENTS } from "@/lib/money";

/**
 * Valor del ajuste en pesos, entero y distinto de cero, con signo: positivo
 * aumenta la deuda, negativo la disminuye. Acepta puntos de miles
 * (`-48.000`, `+5.000`, `12000`).
 */
const signedPesos = z
  .string("Escribe el valor del ajuste.")
  .trim()
  .min(1, { message: "Escribe el valor del ajuste.", abort: true })
  .transform((v, ctx) => {
    const m = /^([+-]?)\s*(\d{1,3}(?:\.\d{3})+|\d+)$/.exec(v);
    if (!m) {
      ctx.addIssue({
        code: "custom",
        message: "Escribe el valor en pesos, sin decimales: positivo aumenta la deuda y negativo la disminuye (p. ej. -48.000).",
      });
      return z.NEVER;
    }
    const absolute = Number((m[2] ?? "").replaceAll(".", ""));
    if (absolute === 0) {
      ctx.addIssue({ code: "custom", message: "El ajuste no puede ser cero." });
      return z.NEVER;
    }
    if (absolute > MAX_COP_FOR_CENTS) {
      ctx.addIssue({ code: "custom", message: "El valor es demasiado alto." });
      return z.NEVER;
    }
    return m[1] === "-" ? -absolute : absolute;
  });

/** Ajuste manual a una cuota. La cuota y el lote se validan contra el proyecto de la sesión. */
export const manualAdjustmentSchema = z.object({
  feeId: z.uuid("La cuota no es válida."),
  lotId: z.uuid("El lote no es válido."),
  amount: signedPesos,
  reason: z
    .string("Escribe el motivo del ajuste.")
    .trim()
    .min(1, "Escribe el motivo del ajuste.")
    .max(300, "El motivo no puede pasar de 300 caracteres."),
  /**
   * Saldo a favor que mostró la vista previa (pesos). Al confirmar, si el
   * recalculado no coincide, no se registra: el usuario debe revisarlo de nuevo.
   */
  expectedCredit: z.coerce.number().int().min(0).max(MAX_COP_FOR_CENTS).optional(),
});

export type ManualAdjustmentInput = z.infer<typeof manualAdjustmentSchema>;
