import "server-only";

import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";

import type * as schema from "@/db/schema";

/** Cualquier base Drizzle con el esquema del proyecto (postgres-js o PGlite en pruebas). */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
