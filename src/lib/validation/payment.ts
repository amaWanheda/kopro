import { z } from "zod";

import { MAX_COP_FOR_CENTS } from "@/lib/money";

/**
 * Lo que envía el portal para pagar: el total del saldo, un abono parcial o
 * la siguiente cuota por adelantado (el servidor comprueba que sea esa).
 * El total lo calcula el servidor; del abono parcial solo se acepta el valor,
 * que el servidor valida contra el saldo y el mínimo del proyecto. Proyecto,
 * lote y residente salen de la sesión.
 */
export const paymentIntentInputSchema = z.discriminatedUnion(
  "mode",
  [
    z.object({ mode: z.literal("total") }),
    z.object({
      mode: z.literal("partial"),
      amount: z
        .number("Escribe el valor del abono en pesos.")
        .int("Escribe el abono en pesos, sin decimales.")
        .positive("El abono debe ser mayor que cero.")
        .max(MAX_COP_FOR_CENTS, "El abono supera el máximo admitido."),
    }),
    z.object({ mode: z.literal("advance"), feeId: z.uuid("Cuota inválida.") }),
  ],
  "Elige si pagas el total o un abono.",
);

export type PaymentIntentInput = z.infer<typeof paymentIntentInputSchema>;
