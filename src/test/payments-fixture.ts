
import type { ResidentSession } from "@/server/auth/resident-session";

import type { TestSql } from "./mariadb";

/**
 * Escenario de pagos compartido por las pruebas: Proyecto A (25 % EA, abono
 * mínimo $50.000) con el lote L1 de Laura y tres cuotas ordinarias de
 * $348.000 (oct, nov y dic 2026), IBC 17,5 % en esos meses. L2 es del mismo
 * proyecto sin Laura; L3 es de otro proyecto.
 */
export const P1 = "10000000-0000-4000-8000-000000000001";
export const P2 = "10000000-0000-4000-8000-000000000002";
export const L1 = "20000000-0000-4000-8000-000000000001";
export const L2 = "20000000-0000-4000-8000-000000000002";
export const L3 = "20000000-0000-4000-8000-000000000003";
export const R1 = "30000000-0000-4000-8000-000000000001";
/** Pedro: residente del proyecto, sin lote hasta que Laura le pasa L1 (`handOverL1ToPedro`). */
export const R2 = "30000000-0000-4000-8000-000000000002";
export const ADMIN = "90000000-0000-4000-8000-000000000002";
export const OCT = "40000000-0000-4000-8000-000000000010";
export const NOV = "40000000-0000-4000-8000-000000000011";
export const DIC = "40000000-0000-4000-8000-000000000012";
export const TODAY = "2026-12-18";
/** 10 a. m. del 18/12/2026 en Bogotá. */
export const NOW = new Date("2026-12-18T15:00:00.000Z");
// Mora al 18/12/2026 al 25 % EA, interés simple (calculada aparte): octubre 16.600, noviembre 10.002, diciembre 3.618.
export const TOTAL = 3 * 348_000 + 16_600 + 10_002 + 3_618;

export const residentSession = (over: Partial<ResidentSession> = {}): ResidentSession => ({
  role: "residente",
  dataConsentAccepted: true,
  userName: "Laura",
  sessionId: "50000000-0000-4000-8000-000000000001",
  residentId: R1,
  projectId: P1,
  projectName: "Proyecto A",
  lotId: L1,
  lotLabel: "Manzana 4 · Lote 12",
  ...over,
});

export const pedroSession = (over: Partial<ResidentSession> = {}) =>
  residentSession({ residentId: R2, sessionId: "50000000-0000-4000-8000-000000000002", userName: "Pedro", ...over });

/**
 * L1 cambia de residente (cada lote tiene uno solo): los intentos que Laura ya
 * abrió siguen vivos en Wompi y Pedro abre los suyos.
 */
export async function handOverL1ToPedro(sql: TestSql): Promise<void> {
  await sql.exec(`
    delete from lot_residents where lot_id = '${L1}';
    insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P1}', '${L1}', '${R2}', 'owner');
  `);
}

/** IBC del fixture: 1,5 × 16,6667 = 25,00005 → tasa de mora de 25,00 % EA, la de los valores esperados. */
export const FIXTURE_IBC = "16.6667";

export async function seedPaymentsFixture(sql: TestSql): Promise<void> {
  await sql.exec(`
    insert into projects (id, name, nit, min_partial_payment) values
      ('${P1}', 'Proyecto A', '900123456', 50000), ('${P2}', 'Proyecto B', '900654321', null);
    -- ADMIN: usuario de la administración (sin contraseña), autor de los registros.
    insert into users (id, name, email) values ('${ADMIN}', 'Admin', 'admin@demo.test');
    insert into staff_members (user_id, role, status) values ('${ADMIN}', 'admin', 'active');
    insert into staff_project_access (user_id, project_id) values ('${ADMIN}', '${P1}');
    -- IBC de 16,6667 %: tasa de mora 1,5 × IBC = 25,00 % EA (redondeada a dos decimales).
    insert into ibc_rates (month, rate_pct, recorded_by) values
      ('2026-10-01', ${FIXTURE_IBC}, '${ADMIN}'), ('2026-11-01', ${FIXTURE_IBC}, '${ADMIN}'), ('2026-12-01', ${FIXTURE_IBC}, '${ADMIN}');
    insert into lots (id, project_id, block_number, lot_number, area_m2, location) values
      ('${L1}', '${P1}', '4', '12', 120.5, 'corner'), ('${L2}', '${P1}', '4', '13', 98, 'middle'),
      ('${L3}', '${P2}', '4', '12', 100, 'middle');
    insert into residents (id, project_id, full_name, document_hash, document_last4) values
      ('${R1}', '${P1}', 'Laura Gómez', '${"a".repeat(64)}', '4050'),
      ('${R2}', '${P1}', 'Pedro Ruiz', '${"b".repeat(64)}', '7788');
    insert into lot_residents (project_id, lot_id, resident_id, relation) values
      ('${P1}', '${L1}', '${R1}', 'owner');
    -- Cada cuota se generó el día 1 de su periodo (no la fecha real): el saldo a favor se les aplica desde ahí.
    insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by, created_at) values
      ('${DIC}', '${P1}', '${L1}', '2026-12-01', 'ordinary', 348000, 'Acta 12', '${ADMIN}', '2026-12-01 12:00:00'),
      ('${OCT}', '${P1}', '${L1}', '2026-10-01', 'ordinary', 348000, 'Acta 12', '${ADMIN}', '2026-10-01 12:00:00'),
      ('${NOV}', '${P1}', '${L1}', '2026-11-01', 'ordinary', 348000, 'Acta 12', '${ADMIN}', '2026-11-01 12:00:00'),
      ('40000000-0000-4000-8000-000000000020', '${P1}', '${L2}', '2026-09-01', 'ordinary', 1000, 'Acta 12', '${ADMIN}', '2026-09-01 12:00:00'),
      ('40000000-0000-4000-8000-000000000030', '${P2}', '${L3}', '2026-09-01', 'ordinary', 1000, 'Acta 1', '${ADMIN}', '2026-09-01 12:00:00');
  `);
}
