import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { createServer } from "node:http";

import { hashPassword } from "better-auth/crypto";

import { DATA_CONSENT_VERSION } from "@/config/auth";
import { documentLast4, hashDocument } from "@/server/auth/crypto";
import { createTestDb, type TestSql } from "@/test/mariadb-db";

import { BACKEND_PORT, E2E_DB_SUFFIX, E2E_ENV, E2E_MAIL_DIR } from "./env";

/**
 * Backend de las pruebas e2e: una base MariaDB propia (`kopro_test_e2e`, la misma
 * que usa la app por `E2E_ENV.DATABASE_URL`) recreada con las migraciones reales.
 * Los dos ingresos (residentes y administración) son los de verdad, sobre la misma base.
 * `POST /seed` crea un proyecto con un usuario del panel (en `users`, `accounts` y
 * `staff_members`, como `pnpm admin:create`) para que cada prueba tenga el suyo;
 * con `cedula`, en vez del usuario crea un residente en la manzana 4, lote 12, con
 * sus `fees`. `minPartialPayment`, el abono mínimo del proyecto, e
 * `ibc` registra el IBC de esos meses si aún no existe (la tabla es nacional).
 *
 * Wompi simulado: `GET /wompi/v1/transactions/:id` (con la llave privada de
 * prueba) responde lo registrado con `POST /wompi/transactions`.
 * `GET /inspect/payments?project=` muestra intentos y pagos de un proyecto.
 * Con `joinProject` (nombre), `POST /seed` crea el usuario del panel en ese
 * proyecto ya existente en vez de crear otro. `lots` crea lotes en el proyecto
 * (manzana, lote y estado) antes del usuario; con `resident`, cada uno con un
 * residente asignado (solo esos reciben las cuotas generadas).
 *
 * Los residentes sembrados ya aceptaron la versión vigente de la política de
 * datos, para ir directo al portal; con `dataConsent: false`, el de `cedula`
 * nace sin autorización y ve la pantalla de autorización.
 */
type Body = {
  project?: string;
  role?: string;
  email?: string;
  password?: string;
  cedula?: string;
  /** false: el residente de `cedula` nace sin autorizar la política de datos. */
  dataConsent?: boolean;
  fees?: { period: string; amount: number; kind?: "ordinary" | "extraordinary" | "fine"; note?: string }[];
  minPartialPayment?: number;
  ibc?: Record<string, string>;
  /** Lotes extra del proyecto, p. ej. vendidos para generar cuotas. */
  lots?: { block: string; lot: string; status: "available" | "sold"; resident?: boolean }[];
  /** Proyecto existente (por nombre) para el usuario del panel. */
  joinProject?: string;
  /** Transacción del Wompi simulado. */
  id?: string;
  reference?: string;
  amount_in_cents?: number;
  status?: string;
};

let db: TestSql | undefined;
/**
 * Consulta con parámetros `?` contra la base de las e2e. Cada sentencia va sola
 * (autocommit): si choca con la de otra prueba en paralelo (deadlock), se repite.
 */
async function sql<T = Record<string, unknown>>(statement: string, params: unknown[] = []): Promise<T[]> {
  if (!db) throw new Error("La base de las e2e aún no existe.");
  for (let attempt = 1; ; attempt++) {
    try {
      return (await db.query<T>(statement, params)).rows;
    } catch (error) {
      const deadlock = (error as { code?: unknown }).code === "ER_LOCK_DEADLOCK";
      if (!deadlock || attempt >= 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20 * attempt));
    }
  }
}
const wompiTransactions = new Map<string, object>();

/** Columnas de la autorización vigente de la política de datos, aceptada en el portal. */
const CONSENT_COLUMNS = "data_consent_at, data_consent_version, data_consent_channel";
const CONSENT_VALUES = `utc_timestamp(), '${DATA_CONSENT_VERSION}', 'portal'`;
const NO_CONSENT_VALUES = "null, null, null";

async function seedResident(
  projectId: string,
  cedula: string,
  fees: Body["fees"] = [],
  dataConsent = true,
): Promise<void> {
  const [lotId, residentId] = [randomUUID(), randomUUID()];
  const hash = hashDocument(E2E_ENV.DOCUMENT_HMAC_SECRET, cedula);
  await sql(
    `insert into lots (id, project_id, block_number, lot_number, area_m2, location, status)
     values (?, ?, '4', '12', 100, 'middle', 'sold')`,
    [lotId, projectId],
  );
  await sql(
    `insert into residents (id, project_id, full_name, document_hash, document_last4, ${CONSENT_COLUMNS})
     values (?, ?, 'Laura Gómez', ?, ?, ${dataConsent ? CONSENT_VALUES : NO_CONSENT_VALUES})`,
    [residentId, projectId, hash, documentLast4(cedula)],
  );
  await sql(
    `insert into lot_residents (project_id, lot_id, resident_id, relation) values (?, ?, ?, 'owner')`,
    [projectId, lotId, residentId],
  );
  if (fees.length === 0) return;
  const adminId = await seedAdmin();
  for (const fee of fees) {
    const reason = fee.kind === "fine" ? "Multa de prueba" : null;
    // Cada extraordinaria apunta a su definición, con su nota obligatoria.
    let definitionId: string | null = null;
    if (fee.kind === "extraordinary") {
      definitionId = randomUUID();
      await sql(
        `insert into extraordinary_fees (id, project_id, period, amount, note, assembly_reference, created_by)
         values (?, ?, ?, ?, ?, 'Acta 1', ?)`,
        [definitionId, projectId, fee.period, fee.amount, fee.note ?? "Reparación de la vía de acceso.", adminId],
      );
    }
    await sql(
      `insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, reason, extraordinary_fee_id, created_by)
       values (?, ?, ?, ?, ?, ?, 'Acta 1', ?, ?, ?)`,
      [randomUUID(), projectId, lotId, fee.period, fee.kind ?? "ordinary", fee.amount, reason, definitionId, adminId],
    );
  }
}

/** Autor de los registros sembrados: un usuario de `users` (sin contraseña ni rol, no puede ingresar). */
const SEED_AUTHOR = "e2e00000-0000-4000-8000-000000000001";
async function seedAdmin(): Promise<string> {
  await sql(`insert ignore into users (id, name, email) values (?, 'Autor de las e2e', 'autor@e2e.test')`, [SEED_AUTHOR]);
  return SEED_AUTHOR;
}

/** Usuario activo de la administración con contraseña, como lo deja `pnpm admin:create`. */
async function seedStaff(email: string, password: string, role: string, projectId: string | null): Promise<void> {
  const id = randomUUID();
  await sql(`insert into users (id, name, email, email_verified) values (?, 'Ana', ?, true)`, [id, email.toLowerCase()]);
  await sql(
    `insert into accounts (id, account_id, provider_id, user_id, password) values (?, ?, 'credential', ?, ?)`,
    [randomUUID(), id, id, await hashPassword(password)],
  );
  await sql(`insert into staff_members (user_id, role, status) values (?, ?, 'active')`, [id, role]);
  if (role !== "superadmin" && projectId) {
    await sql(`insert into staff_project_access (user_id, project_id) values (?, ?)`, [id, projectId]);
  }
}

async function seed(body: Body): Promise<void> {
  const { project, role, email, password, cedula, fees } = body;
  if (body.ibc) {
    const adminId = await seedAdmin();
    for (const [month, rate] of Object.entries(body.ibc)) {
      await sql(
        `insert into ibc_rates (month, rate_pct, recorded_by) values (?, ?, ?)
         on duplicate key update month = month`,
        [month, rate, adminId],
      );
    }
  }
  let projectId: string | null = null;
  if (body.joinProject) {
    const [existing] = await sql<{ id: string }>(`select id from projects where name = ?`, [body.joinProject]);
    projectId = existing?.id ?? null;
  } else if (project) {
    projectId = randomUUID();
    const nit = String(Math.floor(Math.random() * 1e14) + 1e14);
    await sql(
      `insert into projects (id, name, nit, min_partial_payment) values (?, ?, ?, ?)`,
      [projectId, project, nit, body.minPartialPayment ?? null],
    );
  }
  if (projectId && cedula) return seedResident(projectId, cedula, fees, body.dataConsent ?? true);
  for (const lot of projectId ? (body.lots ?? []) : []) {
    const lotId = randomUUID();
    await sql(
      `insert into lots (id, project_id, block_number, lot_number, area_m2, location, status)
       values (?, ?, ?, ?, 100, 'middle', ?)`,
      [lotId, projectId, lot.block, lot.lot, lot.status],
    );
    if (!lot.resident) continue;
    const residentId = randomUUID();
    const cedulaOfLot = String(Math.floor(Math.random() * 9e9) + 1e9);
    await sql(
      `insert into residents (id, project_id, full_name, document_hash, document_last4, ${CONSENT_COLUMNS})
       values (?, ?, ?, ?, ?, ${CONSENT_VALUES})`,
      [
        residentId,
        projectId,
        `Residente ${lot.block}-${lot.lot}`,
        hashDocument(E2E_ENV.DOCUMENT_HMAC_SECRET, cedulaOfLot),
        documentLast4(cedulaOfLot),
      ],
    );
    await sql(
      `insert into lot_residents (project_id, lot_id, resident_id, relation) values (?, ?, ?, 'owner')`,
      [projectId, lotId, residentId],
    );
  }
  if (email && password && role) await seedStaff(email, password, role, projectId);
}

function wompi(method: string, path: string, body: Body, auth?: string): [number, object] | null {
  if (path === "/wompi/transactions" && method === "POST") {
    const { id = "", reference, amount_in_cents, status } = body;
    wompiTransactions.set(id, {
      id,
      reference,
      amount_in_cents,
      status,
      currency: "COP",
      payment_method_type: "PSE",
      status_message: null,
      customer_email: "no-debe-guardarse@example.com",
      created_at: new Date().toISOString(),
      finalized_at: status === "PENDING" ? null : new Date().toISOString(),
    });
    return [200, {}];
  }
  const match = /^\/wompi\/v1\/transactions\/([^/]+)$/.exec(path);
  if (!match || method !== "GET") return null;
  if (auth !== `Bearer ${E2E_ENV.WOMPI_PRIVATE_KEY}`) return [401, { error: { type: "INVALID_ACCESS_TOKEN" } }];
  const data = wompiTransactions.get(decodeURIComponent(match[1] ?? ""));
  return data ? [200, { data }] : [404, { error: { type: "NOT_FOUND_ERROR" } }];
}

async function inspectPayments(projectId: string): Promise<object> {
  const intents = await sql<{ reference: string; amount: number; status: string }>(
    `select reference, amount, status from payment_intents where project_id = ?`,
    [projectId],
  );
  const planned = await sql<{ period: string; interest: number; capital: number }>(
    `select date_format(f.period, '%Y-%m-%d') as period, a.interest, a.capital
     from payment_intent_allocations a join fees f on f.id = a.fee_id
     where a.project_id = ? order by f.period, f.kind <> 'ordinary', f.kind`,
    [projectId],
  );
  const [paid] = await sql<{ n: number }>(`select count(*) as n from payments where project_id = ?`, [projectId]);
  const credits = await sql<{ amount: number }>(`select amount from lot_credits where project_id = ?`, [projectId]);
  const receipts = await sql<{ number: number }>(
    `select number from receipts where project_id = ? order by number`,
    [projectId],
  );
  // Enteros como números, igual que los devolvía `::int` en Postgres.
  return {
    intents: intents.map((i) => ({ ...i, amount: Number(i.amount) })),
    planned: planned.map((p) => ({ period: p.period, interest: Number(p.interest), capital: Number(p.capital) })),
    payments: Number(paid?.n),
    credits: credits.map((c) => Number(c.amount)),
    receipts: receipts.map((r) => Number(r.number)),
  };
}

async function handle(
  method: string,
  path: string,
  body: Body,
  auth?: string,
  query?: URLSearchParams,
): Promise<[number, object]> {
  if (path === "/health") return [200, {}];
  const fromWompi = wompi(method, path, body, auth);
  if (fromWompi) return fromWompi;
  if (path === "/inspect/payments") {
    const [project] = await sql<{ id: string }>(`select id from projects where name = ?`, [query?.get("project") ?? ""]);
    return project ? [200, await inspectPayments(project.id)] : [404, {}];
  }
  if (path === "/seed") {
    await seed(body);
    return [200, {}];
  }
  return [404, { error_code: "not_found", msg: "x" }];
}

async function main() {
  // La base queda al terminar (no hay `afterAll` aquí); la próxima corrida la recrea.
  db = (await createTestDb({ suffix: E2E_DB_SUFFIX })).sql;
  // Los correos de la corrida anterior sobran.
  await rm(E2E_MAIL_DIR, { recursive: true, force: true });

  createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    let result: [number, object];
    try {
      const { pathname, searchParams } = new URL(request.url ?? "/", "http://backend");
      const body = text ? (JSON.parse(text) as Body) : {};
      result = await handle(request.method ?? "GET", pathname, body, request.headers.authorization, searchParams);
    } catch (error) {
      console.error(error);
      result = [500, { msg: "error" }];
    }
    response.writeHead(result[0], { "content-type": "application/json" });
    response.end(JSON.stringify(result[1]));
  }).listen(BACKEND_PORT, "127.0.0.1");
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
