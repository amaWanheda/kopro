import type { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import postgres from "postgres";

import { documentLast4, hashDocument } from "@/server/auth/crypto";
import { createTestDb } from "@/test/pglite";

import { AUTH_PORT, DB_PORT, E2E_ENV } from "./env";

/**
 * Backend de las pruebas e2e: Postgres en memoria con las migraciones reales y
 * un Supabase Auth simulado, solo con los endpoints que usan el panel y el portal.
 * `POST /seed` crea un proyecto con un usuario para que cada prueba tenga el suyo;
 * con `cedula`, en vez del usuario crea un residente en la manzana 4, lote 12, con
 * sus `fees`. `lateRatePct` y `minPartialPayment`, los parámetros de cobro del proyecto, e
 * `ibc` registra el IBC de esos meses si aún no existe (la tabla es nacional).
 *
 * Wompi simulado: `GET /wompi/v1/transactions/:id` (con la llave privada de
 * prueba) responde lo registrado con `POST /wompi/transactions`.
 * `GET /inspect/payments?project=` muestra intentos y pagos de un proyecto.
 * Con `joinProject` (nombre), `POST /seed` crea el usuario del panel en ese
 * proyecto ya existente en vez de crear otro. `lots` crea lotes en el proyecto
 * (manzana, lote y estado) antes del usuario; con `resident`, cada uno con un
 * residente asignado (solo esos reciben las cuotas generadas).
 */
type User = { id: string; email: string; password: string; app_metadata: Record<string, unknown> };
type Body = Partial<Omit<User, "id">> & {
  project?: string;
  role?: string;
  cedula?: string;
  token_hash?: string;
  fees?: { period: string; amount: number; kind?: "ordinary" | "extraordinary" | "fine" }[];
  lateRatePct?: string;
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

// Por el mismo socket que la aplicación, para respetar sus turnos.
const sql = postgres(E2E_ENV.DATABASE_URL);
const users = new Map<string, User>();
const wompiTransactions = new Map<string, object>();

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const publicUser = ({ id, email, app_metadata }: User) => ({
  id,
  email,
  app_metadata,
  user_metadata: {},
  aud: "authenticated",
  created_at: new Date(0).toISOString(),
});

function session(user: User) {
  const payload = [
    encode({ alg: "HS256", typ: "JWT" }),
    encode({
      sub: user.id,
      app_metadata: user.app_metadata,
      role: "authenticated",
      aud: "authenticated",
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  ].join(".");
  const signature = createHmac("sha256", "e2e").update(payload).digest("base64url");
  return {
    access_token: `${payload}.${signature}`,
    refresh_token: randomUUID(),
    token_type: "bearer",
    expires_in: 3600,
    user: publicUser(user),
  };
}

function bearer(header: string | undefined): User | undefined {
  const claims = header?.split(".")[1];
  if (!claims) return undefined;
  const { sub } = JSON.parse(Buffer.from(claims, "base64url").toString()) as { sub?: string };
  return sub ? users.get(sub) : undefined;
}

async function createUser(body: Body): Promise<User | null> {
  const { email = "", password = "", app_metadata = {} } = body;
  if ([...users.values()].some((u) => u.email === email)) return null;
  const user = { id: randomUUID(), email, password, app_metadata };
  users.set(user.id, user);
  await sql`insert into auth.users (id, email, raw_app_meta_data)
    values (${user.id}, ${email}, ${JSON.stringify(app_metadata)}::text::jsonb)`;
  return user;
}

async function seedResident(projectId: string, cedula: string, fees: Body["fees"] = []): Promise<void> {
  const [lotId, residentId] = [randomUUID(), randomUUID()];
  const hash = hashDocument(E2E_ENV.DOCUMENT_HMAC_SECRET, cedula);
  await sql`insert into lots (id, project_id, block_number, lot_number, area_m2, location, status)
    values (${lotId}, ${projectId}, '4', '12', 100, 'middle', 'sold')`;
  await sql`insert into residents (id, project_id, full_name, document_hash, document_last4)
    values (${residentId}, ${projectId}, 'Laura Gómez', ${hash}, ${documentLast4(cedula)})`;
  await sql`insert into lot_residents (project_id, lot_id, resident_id, relation)
    values (${projectId}, ${lotId}, ${residentId}, 'owner')`;
  if (fees.length === 0) return;
  const adminId = await seedAdmin();
  for (const fee of fees) {
    const reason = fee.kind === "fine" ? "Multa de prueba" : null;
    await sql`insert into fees (project_id, lot_id, period, kind, amount, assembly_reference, reason, created_by)
      values (${projectId}, ${lotId}, ${fee.period}, ${fee.kind ?? "ordinary"}, ${fee.amount}, 'Acta 1', ${reason}, ${adminId})`;
  }
}

async function seedAdmin(): Promise<string> {
  const adminId = randomUUID();
  await sql`insert into auth.users (id) values (${adminId})`;
  return adminId;
}

async function seed(body: Body): Promise<void> {
  const { project, role, email, password, cedula, fees } = body;
  if (body.ibc) {
    const adminId = await seedAdmin();
    for (const [month, rate] of Object.entries(body.ibc)) {
      await sql`insert into ibc_rates (month, rate_pct, recorded_by) values (${month}, ${rate}, ${adminId})
        on conflict (month) do nothing`;
    }
  }
  let projectId: string | null = null;
  if (body.joinProject) {
    const [existing] = await sql`select id from projects where name = ${body.joinProject}`;
    projectId = (existing?.id as string | undefined) ?? null;
  } else if (project) {
    projectId = randomUUID();
    const nit = String(Math.floor(Math.random() * 1e14) + 1e14);
    await sql`insert into projects (id, name, nit, late_interest_rate_pct, min_partial_payment)
      values (${projectId}, ${project}, ${nit}, ${body.lateRatePct ?? null}, ${body.minPartialPayment ?? null})`;
  }
  if (projectId && cedula) return seedResident(projectId, cedula, fees);
  for (const lot of projectId ? (body.lots ?? []) : []) {
    const lotId = randomUUID();
    await sql`insert into lots (id, project_id, block_number, lot_number, area_m2, location, status)
      values (${lotId}, ${projectId}, ${lot.block}, ${lot.lot}, 100, 'middle', ${lot.status})`;
    if (!lot.resident) continue;
    const residentId = randomUUID();
    const cedulaOfLot = String(Math.floor(Math.random() * 9e9) + 1e9);
    await sql`insert into residents (id, project_id, full_name, document_hash, document_last4)
      values (${residentId}, ${projectId}, ${`Residente ${lot.block}-${lot.lot}`},
        ${hashDocument(E2E_ENV.DOCUMENT_HMAC_SECRET, cedulaOfLot)}, ${documentLast4(cedulaOfLot)})`;
    await sql`insert into lot_residents (project_id, lot_id, resident_id, relation)
      values (${projectId}, ${lotId}, ${residentId}, 'owner')`;
  }
  await createUser({ email, password, app_metadata: { role, project_id: projectId, name: "Ana" } });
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
  const intents = await sql`select reference, amount::int, status from payment_intents where project_id = ${projectId}`;
  const planned = await sql`select f.period::text as period, a.interest::int, a.capital::int
    from payment_intent_allocations a join fees f on f.id = a.fee_id
    where a.project_id = ${projectId} order by f.period`;
  const [paid] = await sql`select count(*)::int as n from payments where project_id = ${projectId}`;
  const credits = await sql`select amount::int from lot_credits where project_id = ${projectId}`;
  const receipts = await sql`select number from receipts where project_id = ${projectId} order by number`;
  return { intents, planned, payments: paid?.n, credits: credits.map((c) => c.amount), receipts: receipts.map((r) => r.number) };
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
    const [project] = await sql`select id from projects where name = ${query?.get("project") ?? ""}`;
    return project ? [200, await inspectPayments(project.id as string)] : [404, {}];
  }
  if (path === "/seed") {
    await seed(body);
    return [200, {}];
  }
  if (path === "/auth/v1/token") {
    const user = [...users.values()].find(
      (u) => u.email === body.email && u.password === body.password,
    );
    return user ? [200, session(user)] : [400, { error_code: "invalid_credentials", msg: "x" }];
  }
  if (path === "/auth/v1/user") {
    const user = bearer(auth);
    return user ? [200, publicUser(user)] : [401, { error_code: "bad_jwt", msg: "x" }];
  }
  if (path === "/auth/v1/admin/generate_link") {
    const user = (await createUser(body)) ?? [...users.values()].find((u) => u.email === body.email);
    // El token de un solo uso es el id del usuario: basta para las pruebas.
    return user ? [200, { ...publicUser(user), hashed_token: user.id }] : [404, {}];
  }
  if (path === "/auth/v1/verify") {
    const user = users.get(body.token_hash ?? "");
    return user ? [200, session(user)] : [403, { error_code: "otp_expired", msg: "x" }];
  }
  if (path === "/auth/v1/logout") return [200, {}];
  if (path === "/auth/v1/admin/users" && method === "POST") {
    const user = await createUser(body);
    return user ? [200, publicUser(user)] : [422, { error_code: "email_exists", msg: "x" }];
  }
  const user = users.get(path.replace("/auth/v1/admin/users/", ""));
  if (user && method === "PUT") {
    Object.assign(user.app_metadata, body.app_metadata);
    await sql`update auth.users set raw_app_meta_data = ${JSON.stringify(user.app_metadata)}::text::jsonb
      where id = ${user.id}`;
    return [200, publicUser(user)];
  }
  return [404, { error_code: "not_found", msg: "x" }];
}

/**
 * El servidor de socket turna las conexiones mensaje a mensaje, y así una puede
 * pisar la consulta a medio enviar de otra. Mientras falte el `Sync` de una
 * consulta se le dice que hay una transacción, y entonces no cambia de conexión.
 */
function keepQueriesWhole(pg: PGlite): void {
  const isInTransaction = pg.isInTransaction.bind(pg);
  const execProtocolRawStream = pg.execProtocolRawStream.bind(pg);
  const partial = new Set([..."PBDECH"].map((c) => c.charCodeAt(0)));
  let halfSent = false;
  pg.isInTransaction = () => halfSent || isInTransaction();
  pg.execProtocolRawStream = async (message, options) => {
    halfSent = partial.has(message[0] ?? 0);
    return execProtocolRawStream(message, options);
  };
}

async function main() {
  const { pg } = await createTestDb();
  keepQueriesWhole(pg);
  await new PGLiteSocketServer({ db: pg, port: DB_PORT, host: "127.0.0.1", maxConnections: 10 }).start();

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
  }).listen(AUTH_PORT, "127.0.0.1");
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
