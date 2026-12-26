import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";

import { hashPassword } from "better-auth/crypto";
import { eq, sql } from "drizzle-orm";

import { getDb } from "@/db/client";
import { seedMode } from "@/db/seed-guard";
import {
  accounts,
  feeMonths,
  fees,
  ibcRates,
  lotResidents,
  lots,
  projects,
  residents,
  staffMembers,
  staffProjectAccess,
  invoiceNumberingRanges,
  users,
  vatRates,
} from "@/db/schema";
import { todayInBogota } from "@/lib/dates";
import { documentLast4, hashDocument } from "@/server/auth/crypto";
import { trySealResidentDocument } from "@/server/crypto/pii";
import { createPaymentIntent } from "@/server/payments/intents";
import { safeErrorDetail } from "@/server/errors";
import { processFinalTransaction } from "@/server/payments/webhook";

import { confirmPreview } from "./lib/preview";

/**
 * Datos de prueba para la base LOCAL de desarrollo (`pnpm db:seed`) o para la
 * base de pruebas remota (`pnpm db:seed:preview`, ver `seedMode`).
 *
 * Repetible: vacía todas las tablas (no las migraciones) y vuelve a sembrar con
 * ids fijos. Solo conserva el IBC oficial que trajo la sincronización diaria. Las cuotas se fechan respecto al mes actual en Bogotá, así que
 * siempre hay cuotas pagadas, vencidas, del mes y futuras.
 *
 * Se niega a correr en producción, y fuera de local salvo en preview con
 * SEED_ALLOW_PREVIEW=true y confirmación. En preview no crea un superadmin ni
 * muestra contraseñas: el autor de los registros es un usuario sin acceso.
 * Todo es ficticio: nombres, cédulas y teléfonos inventados.
 */

const PROJECT_ID = "5eed0000-0000-4000-8000-000000000001";
/** Segundo proyecto, sin lotes: para probar a quien entra a varios proyectos. */
const SECOND_PROJECT_ID = "5eed0000-0000-4000-8000-000000000002";
const SECOND_PROJECT_NAME = "Altos del Bosque (demo)";
/** Contador de prueba con acceso a los dos proyectos (solo en local). */
const SEED_ACCOUNTANT = "5eed0000-0000-4000-8000-0000000000ac";
const SEED_ACCOUNTANT_EMAIL = "contador@kopro.local";
/** Superadmin de prueba: autor de los registros sembrados y usuario para entrar al panel. */
const SEED_ACTOR = "5eed0000-0000-4000-8000-0000000000ad";
const SEED_ADMIN_EMAIL = "superadmin@kopro.local";
/** En preview, el autor sembrado es un usuario sin contraseña ni rol: no puede entrar. */
const SEED_SYSTEM_EMAIL = "siembra@kopro.invalid";
/** Sesión (ficticia, no se guarda) de Laura (residente) en su pago de ejemplo. */
const SEED_RESIDENT_SESSION_ID = "5eed0000-0000-4000-8000-0000000000ae";
const ORDINARY_FEE = 350_000;
/**
 * IBC oficial (modalidad «CONSUMO Y ORDINARIO», conjunto pare-7x5i de datos.gov.co), consultado
 * el 24/12/2026 y fijo aquí para que la semilla no dependa de la red. Se siembra como automático,
 * igual que lo guardaría la sincronización diaria, así que ella no ve diferencias ni duplica nada.
 */
const SEED_OFFICIAL_IBC = [
  { month: "2026-09-01", ratePct: "19.49", resolution: "1260", validTo: "2026-09-30" },
  { month: "2026-10-01", ratePct: "19.06", resolution: "1472", validTo: "2026-10-31" },
  { month: "2026-11-01", ratePct: "18.89", resolution: "1707", validTo: "2026-11-30" },
  { month: "2026-12-01", ratePct: "19.51", resolution: "1908", validTo: "2026-12-31" },
] as const;
/** Cuándo se consultaron los valores de `SEED_OFFICIAL_IBC`. */
const SEED_OFFICIAL_IBC_FETCHED_AT = new Date("2026-12-24T20:00:00Z");
/** Meses de cuotas antes del actual. */
const PAST_MONTHS = 3;

type SeedLot = {
  id: string;
  block: string;
  lot: string;
  area: string;
  location: "corner" | "middle";
  resident?: { id: string; name: string; cedula: string; phone: string };
};

const LOTS: SeedLot[] = [
  {
    id: "5eed0000-0000-4000-8000-000000000101",
    block: "1",
    lot: "1",
    area: "180.50",
    location: "corner",
    resident: { id: "5eed0000-0000-4000-8000-000000000201", name: "Laura Gómez (demo)", cedula: "1000000001", phone: "+573000000001" },
  },
  {
    id: "5eed0000-0000-4000-8000-000000000102",
    block: "1",
    lot: "2",
    area: "120.00",
    location: "middle",
    resident: { id: "5eed0000-0000-4000-8000-000000000202", name: "Pedro Ruiz (demo)", cedula: "1000000002", phone: "+573000000002" },
  },
  {
    id: "5eed0000-0000-4000-8000-000000000103",
    block: "1",
    lot: "3",
    area: "120.00",
    location: "middle",
    resident: { id: "5eed0000-0000-4000-8000-000000000203", name: "Marta Díaz (demo)", cedula: "1000000003", phone: "+573000000003" },
  },
  {
    id: "5eed0000-0000-4000-8000-000000000104",
    block: "2",
    lot: "1",
    area: "200.00",
    location: "corner",
    resident: { id: "5eed0000-0000-4000-8000-000000000204", name: "Jorge Pérez (demo)", cedula: "1000000004", phone: "+573000000004" },
  },
  { id: "5eed0000-0000-4000-8000-000000000105", block: "2", lot: "2", area: "115.25", location: "middle" },
  { id: "5eed0000-0000-4000-8000-000000000106", block: "2", lot: "3", area: "115.25", location: "middle" },
];

/** Primer día del mes `offset` meses después del de `today` (`YYYY-MM-DD`). */
function monthStart(today: string, offset: number): string {
  const [year, month] = today.split("-").map(Number) as [number, number];
  const index = year * 12 + (month - 1) + offset;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}-01`;
}

async function main(): Promise<void> {
  const { values: args } = parseArgs({ options: { preview: { type: "boolean", default: false } } });
  const mode = seedMode(process.env, args.preview);
  if (mode === "preview") await confirmPreview("Sembrar datos ficticios, BORRANDO todos los datos actuales,");
  const secret = process.env.DOCUMENT_HMAC_SECRET;
  if (!secret || secret.length < 32) throw new Error("Falta DOCUMENT_HMAC_SECRET (mínimo 32 caracteres).");

  const db = getDb();
  const today = todayInBogota();
  const current = monthStart(today, 0);
  const periods = Array.from({ length: PAST_MONTHS + 2 }, (_, i) => monthStart(today, i - PAST_MONTHS));

  // El IBC oficial que trajo la sincronización (datos.gov.co) no es de prueba: se conserva.
  const officialIbc = await db.select().from(ibcRates).where(eq(ibcRates.source, "automatic"));

  // Vacía todo (no las migraciones). `truncate` no dispara los triggers de inmutabilidad.
  const [tables] = (await db.execute(
    sql`select table_name as name from information_schema.tables
        where table_schema = database() and table_type = 'BASE TABLE' and table_name <> '__drizzle_migrations'`,
  )) as unknown as [{ name: string }[]];
  // En una transacción para que todo vaya por la MISMA conexión (el pool, o ProxySQL en
  // Layerbase, podría usar otra): `foreign_key_checks` es de la sesión.
  await db.transaction(async (tx) => {
    await tx.execute(sql`set foreign_key_checks = 0`);
    try {
      for (const { name } of tables) await tx.execute(sql.raw(`truncate table \`${name}\``));
    } finally {
      await tx.execute(sql`set foreign_key_checks = 1`);
    }
  });

  await db.insert(projects).values({
    id: PROJECT_ID,
    name: "Monteluz (demo)",
    nit: "900999001",
    status: "active",
    minPartialPayment: 50_000,
  });
  await db.insert(projects).values({
    id: SECOND_PROJECT_ID,
    name: SECOND_PROJECT_NAME,
    nit: "900999002",
    status: "active",
  });

  // Local: superadmin de prueba con una contraseña nueva en cada siembra (se muestra al final).
  // Preview: solo un usuario autor, sin contraseña ni rol (el superadmin se crea con admin:create:preview).
  let adminPassword: string | null = null;
  let accountantPassword: string | null = null;
  if (mode === "local") {
    adminPassword = `${randomBytes(9).toString("base64url")}7a`;
    await db.insert(users).values({ id: SEED_ACTOR, name: "Superadmin de prueba", email: SEED_ADMIN_EMAIL, emailVerified: true });
    await db.insert(accounts).values({
      accountId: SEED_ACTOR,
      providerId: "credential",
      userId: SEED_ACTOR,
      password: await hashPassword(adminPassword),
    });
    await db
      .insert(staffMembers)
      .values({ userId: SEED_ACTOR, role: "superadmin", status: "active", activeProjectId: PROJECT_ID });

    // Contador con los dos proyectos: al entrar elige uno y cambia con el selector.
    accountantPassword = `${randomBytes(9).toString("base64url")}7a`;
    await db
      .insert(users)
      .values({ id: SEED_ACCOUNTANT, name: "Contador de prueba", email: SEED_ACCOUNTANT_EMAIL, emailVerified: true });
    await db.insert(accounts).values({
      accountId: SEED_ACCOUNTANT,
      providerId: "credential",
      userId: SEED_ACCOUNTANT,
      password: await hashPassword(accountantPassword),
    });
    await db.insert(staffMembers).values({ userId: SEED_ACCOUNTANT, role: "contador", status: "active" });
    await db.insert(staffProjectAccess).values([
      { userId: SEED_ACCOUNTANT, projectId: PROJECT_ID },
      { userId: SEED_ACCOUNTANT, projectId: SECOND_PROJECT_ID },
    ]);
  } else {
    await db.insert(users).values({ id: SEED_ACTOR, name: "Siembra de prueba (sin acceso)", email: SEED_SYSTEM_EMAIL, emailVerified: false });
  }

  // Solo IBC oficial, nunca inventado: el que ya trajo la sincronización y el fijo de
  // `SEED_OFFICIAL_IBC` en los meses que aquel no tiene. Un mes sin IBC (p. ej. uno aún no
  // publicado) no se siembra: su mora no se liquida hasta que llegue.
  if (officialIbc.length > 0) await db.insert(ibcRates).values(officialIbc);
  const synced = new Set(officialIbc.map((r) => r.month));
  const fixed = SEED_OFFICIAL_IBC.filter((r) => !synced.has(r.month));
  if (fixed.length > 0) {
    await db.insert(ibcRates).values(
      fixed.map((r) => ({
        month: r.month,
        ratePct: r.ratePct,
        source: "automatic" as const,
        resolution: r.resolution,
        validFrom: r.month,
        validTo: r.validTo,
        fetchedAt: SEED_OFFICIAL_IBC_FETCHED_AT,
        recordedBy: null,
      })),
    );
  }
  const seededIbc = [...officialIbc.map((r) => r.month), ...fixed.map((r) => r.month)].sort();

  await db.insert(lots).values(
    LOTS.map((l) => ({
      id: l.id,
      projectId: PROJECT_ID,
      blockNumber: l.block,
      lotNumber: l.lot,
      areaM2: l.area,
      location: l.location,
      status: l.resident ? ("sold" as const) : ("available" as const),
    })),
  );

  const sold = LOTS.filter((l): l is SeedLot & { resident: NonNullable<SeedLot["resident"]> } => !!l.resident);
  await db.insert(residents).values(
    sold.map(({ resident: r }) => ({
      id: r.id,
      projectId: PROJECT_ID,
      fullName: r.name,
      documentHash: hashDocument(secret, r.cedula),
      documentLast4: documentLast4(r.cedula),
      // Cifrada con PII_ENCRYPTION_KEY (si falta, queda vacía y se guarda en su primer ingreso).
      documentEncrypted: trySealResidentDocument({ projectId: PROJECT_ID, residentId: r.id }, r.cedula),
      phone: r.phone,
    })),
  );
  await db.insert(lotResidents).values(
    sold.map((l) => ({ projectId: PROJECT_ID, lotId: l.id, residentId: l.resident.id, relation: "owner" as const })),
  );

  await db.insert(feeMonths).values(
    periods.map((period) => ({
      projectId: PROJECT_ID,
      period,
      amount: ORDINARY_FEE,
      assemblyReference: "Acta 1 (demo)",
      createdBy: SEED_ACTOR,
    })),
  );
  // Tarifa del IVA de la facturación (parámetro por proyecto con vigencia; hoy 19 %).
  await db.insert(vatRates).values(
    [PROJECT_ID, SECOND_PROJECT_ID].map((projectId) => ({
      projectId,
      validFrom: "2026-01-01",
      ratePct: "19.00",
      createdBy: SEED_ACTOR,
    })),
  );
  // Resolución de numeración del set de pruebas de la DIAN (habilitación), solo en el primer proyecto.
  // Su clave técnica va en DIAN_TEST_TECHNICAL_KEY, nunca en la base.
  await db.insert(invoiceNumberingRanges).values({
    projectId: PROJECT_ID,
    resolutionNumber: "18760000001",
    resolutionDate: "2019-01-19",
    prefix: "SETP",
    rangeFrom: 990_000_000,
    rangeTo: 995_000_000,
    validFrom: "2019-01-19",
    validTo: "2030-01-19",
    nextNumber: 990_000_000,
    createdBy: SEED_ACTOR,
  });
  // Cada cuota se genera el día 1 de su periodo, como en la operación real.
  await db.insert(fees).values(
    sold.flatMap((l) =>
      periods.map((period) => ({
        projectId: PROJECT_ID,
        lotId: l.id,
        period,
        kind: "ordinary" as const,
        amount: ORDINARY_FEE,
        assemblyReference: "Acta 1 (demo)",
        createdBy: SEED_ACTOR,
        createdAt: new Date(`${period}T12:00:00.000Z`),
      })),
    ),
  );

  // Un pago aprobado por el camino real (intento + transacción de Wompi en estado final):
  // Laura paga hoy el total exigible. Sus cuotas vencidas quedan pagadas con su mora.
  const laura = sold[0];
  if (!laura) throw new Error("Falta el lote de Laura.");
  const now = new Date();
  const intent = await createPaymentIntent(
    db,
    {
      role: "residente",
      dataConsentAccepted: true,
      userName: laura.resident.name,
      sessionId: SEED_RESIDENT_SESSION_ID,
      residentId: laura.resident.id,
      projectId: PROJECT_ID,
      projectName: "Monteluz (demo)",
      lotId: laura.id,
      lotLabel: `Manzana ${laura.block} · Lote ${laura.lot}`,
    },
    { mode: "total" },
    { now },
  );
  const outcome = await processFinalTransaction(
    db,
    {
      id: `seed-${intent.reference}`,
      reference: intent.reference,
      status: "approved",
      statusMessage: null,
      amountInCents: intent.amount * 100,
      currency: "COP",
      paymentMethodType: "PSE",
      createdAt: now,
      finalizedAt: now,
    },
    intent.reference,
    now,
  );

  const cop = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });
  const lotsSummary =
    mode === "local"
      ? `Panel (/admin/ingresar): ${SEED_ADMIN_EMAIL}  contraseña ${adminPassword ?? ""}
Contador con los dos proyectos: ${SEED_ACCOUNTANT_EMAIL}  contraseña ${accountantPassword ?? ""}

Ingreso de residentes (cédulas ficticias):
${sold.map((l) => `  Manzana ${l.block} · Lote ${l.lot}: ${l.resident.cedula}  ${l.resident.name}`).join("\n")}`
      : `Sin superadmin: créalo con pnpm admin:create:preview.
Residentes ficticios en los lotes ${sold.map((l) => `${l.block}-${l.lot}`).join(", ")} (cédulas en scripts/seed.ts).`;
  console.log(`Base ${mode === "local" ? "local" : "de pruebas (preview)"} sembrada (${today}).
Proyecto: Monteluz (demo)  id ${PROJECT_ID}
Proyecto: ${SECOND_PROJECT_NAME}  id ${SECOND_PROJECT_ID} (sin lotes)
Cuotas ordinarias de ${cop.format(ORDINARY_FEE)}: ${periods.join(", ")} (mes actual ${current}).
IBC oficial: ${seededIbc.map((m) => m.slice(0, 7)).join(", ") || "ninguno"} (conservado de la sincronización: ${officialIbc.map((r) => r.month.slice(0, 7)).join(", ") || "ninguno"}). Meses con cuotas sin IBC: ${periods.filter((m) => !seededIbc.includes(m)).map((m) => m.slice(0, 7)).join(", ") || "ninguno"}.
Pago de Laura (1-1): ${cop.format(intent.amount)}, resultado ${outcome}.

${lotsSummary}
Lotes sin propietario: ${LOTS.filter((l) => !l.resident)
    .map((l) => `${l.block}-${l.lot}`)
    .join(", ")}`);
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    // Los errores de la base traen la consulta y sus parámetros (hashes de cédula): solo el código.
    if (error instanceof Error && error.message.startsWith("Failed query")) {
      console.error(`La base de datos rechazó la operación: ${safeErrorDetail(error)}.`);
    } else {
      console.error(error instanceof Error ? error.message : "No se pudo sembrar la base.");
    }
    process.exit(1);
  },
);
