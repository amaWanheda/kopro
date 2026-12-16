import { sql } from "drizzle-orm";
import { bigint, check, index, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

import { conjuntos } from "./conjuntos";

/** Unidad privada (apartamento, casa, local). */
export const units = pgTable(
  "units",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conjuntoId: uuid("conjunto_id")
      .notNull()
      .references(() => conjuntos.id),
    /** Torre o bloque; null si el conjunto no tiene torres. */
    tower: text("tower"),
    /** Número de la unidad, p. ej. `802`. */
    number: text("number").notNull(),
    /**
     * Saldo en COP (entero). Positivo: la unidad debe. Negativo: saldo a favor.
     * Se actualiza en la misma transacción que el cargo, pago o ajuste que lo mueve.
     */
    balance: bigint("balance", { mode: "number" }).notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("units_conjunto_tower_number_unique")
      .on(t.conjuntoId, t.tower, t.number)
      .nullsNotDistinct(),
    // Destino de las llaves foráneas compuestas: garantiza que lo que cuelga
    // de una unidad pertenece al mismo conjunto.
    unique("units_conjunto_id_unique").on(t.conjuntoId, t.id),
    check("units_number_not_empty", sql`length(trim(${t.number})) > 0`),
    check("units_tower_not_empty", sql`${t.tower} is null or length(trim(${t.tower})) > 0`),
    index("units_conjunto_idx").on(t.conjuntoId),
  ],
).enableRLS();
