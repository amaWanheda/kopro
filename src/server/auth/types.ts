import "server-only";

import type { MySqlDatabase } from "drizzle-orm/mysql-core";
import type { MySql2PreparedQueryHKT, MySql2QueryResultHKT } from "drizzle-orm/mysql2";

import type * as schema from "@/db/schema";

/**
 * Cualquier base Drizzle (mysql2) con el esquema del proyecto: la de la app, la
 * de las pruebas o una transacción abierta (`tx` también lo cumple).
 */
export type Db = MySqlDatabase<MySql2QueryResultHKT, MySql2PreparedQueryHKT, typeof schema>;
