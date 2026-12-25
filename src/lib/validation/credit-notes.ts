import { z } from "zod";

import { MAX_COP_FOR_CENTS } from "@/lib/money";

/** Pesos enteros positivos: número, o texto con o sin puntos de miles (`150.000`). Vacío o 0: la línea no se acredita. */
const creditedPesos = z.union([
  z.number().int("El valor debe ser un entero de pesos.").min(0).max(MAX_COP_FOR_CENTS, "El valor es demasiado alto."),
  z
    .string()
    .trim()
    .transform((v, ctx) => {
      if (v === "") return 0;
      if (!/^(\d{1,3}(\.\d{3})+|\d+)$/.test(v)) {
        ctx.addIssue({ code: "custom", message: "Escribe el valor en pesos, sin decimales (p. ej. 150.000)." });
        return z.NEVER;
      }
      const amount = Number(v.replaceAll(".", ""));
      if (amount > MAX_COP_FOR_CENTS) {
        ctx.addIssue({ code: "custom", message: "El valor es demasiado alto." });
        return z.NEVER;
      }
      return amount;
    }),
]);

/**
 * Rebaja con nota crédito desde el panel: la factura, el motivo (obligatorio,
 * va en la nota) y lo que se acredita de cada línea. Las líneas con 0 se
 * ignoran; debe quedar al menos una. La factura y las líneas se validan contra el
 * proyecto de la sesión en el servidor.
 */
export const manualCreditNoteSchema = z
  .object({
    invoiceId: z.uuid("La factura no es válida."),
    reason: z
      .string("Escribe el motivo de la nota crédito.")
      .trim()
      .min(10, "Escribe el motivo de la nota crédito (al menos 10 caracteres).")
      .max(500, "El motivo no puede pasar de 500 caracteres."),
    lines: z
      .array(z.object({ invoiceLineId: z.uuid("Una línea no es válida."), amount: creditedPesos }))
      .max(100, "Demasiadas líneas."),
  })
  .transform((input, ctx) => {
    const lines = input.lines.filter((l) => l.amount > 0);
    if (lines.length === 0) {
      ctx.addIssue({ code: "custom", path: ["lines"], message: "Escribe cuánto se acredita de al menos una línea." });
      return z.NEVER;
    }
    if (new Set(lines.map((l) => l.invoiceLineId)).size !== lines.length) {
      ctx.addIssue({ code: "custom", path: ["lines"], message: "Una línea está repetida." });
      return z.NEVER;
    }
    return { ...input, lines };
  });

export type ManualCreditNoteInput = z.output<typeof manualCreditNoteSchema>;
