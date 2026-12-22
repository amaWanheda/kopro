import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  decimal,
  index,
  mysqlEnum,
  mysqlTable,
  unique,
  varchar,
} from "drizzle-orm/mysql-core";

import { id, utcDatetime, utcNow, uuid } from "./columns";
import { projects } from "./projects";

/** Esquinero o medianero. */
export const LOT_LOCATIONS = ["corner", "middle"] as const;

/** Disponible o vendido. */
export const LOT_STATUSES = ["available", "sold"] as const;

/** Lote de un proyecto, identificado por manzana y número de lote. */
export const lots = mysqlTable(
  "lots",
  {
    id: id(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    /** Manzana, p. ej. `4` o `B`. En mayúsculas y sin ceros a la izquierda. */
    blockNumber: varchar("block_number", { length: 5 }).notNull(),
    /** Número de lote dentro de la manzana, con el mismo formato. */
    lotNumber: varchar("lot_number", { length: 5 }).notNull(),
    /** Área en m². Decimal exacto: Drizzle la entrega como texto, nunca como float. */
    areaM2: decimal("area_m2", { precision: 10, scale: 2 }).notNull(),
    location: mysqlEnum("location", LOT_LOCATIONS).notNull(),
    status: mysqlEnum("status", LOT_STATUSES).notNull().default("available"),
    /**
     * Saldo en COP (entero). Positivo: el lote debe. Negativo: saldo a favor.
     * Se actualiza en la misma transacción que el cargo, pago o ajuste que lo mueve.
     */
    balance: bigint("balance", { mode: "number" }).notNull().default(0),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    unique("lots_project_block_lot_unique").on(t.projectId, t.blockNumber, t.lotNumber),
    // Destino de las llaves foráneas compuestas: garantiza que lo que cuelga
    // de un lote pertenece al mismo proyecto.
    unique("lots_project_id_unique").on(t.projectId, t.id),
    // Formato único ("4", nunca "04" ni "b"): así el único de arriba no se puede esquivar.
    // `(?-i)`: REGEXP distingue mayúsculas (la intercalación de la base no).
    check("lots_block_number_format", sql`${t.blockNumber} regexp '(?-i)^[1-9A-Z][0-9A-Z]{0,4}$'`),
    check("lots_lot_number_format", sql`${t.lotNumber} regexp '(?-i)^[1-9A-Z][0-9A-Z]{0,4}$'`),
    check("lots_area_m2_positive", sql`${t.areaM2} > 0`),
    index("lots_project_idx").on(t.projectId),
  ],
);
