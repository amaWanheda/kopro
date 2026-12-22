import { beforeEach, describe, expect, it } from "vitest";

import { ADMIN, L1, L2, NOW, P1, P2, R1, R2, residentSession, seedPaymentsFixture, TODAY } from "@/test/payments-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { EVENTS_SECRET, signedWompiEvent, wompiTransaction } from "@/test/wompi-webhook";

import { hashDocument } from "./auth/crypto";
import { authenticateResident } from "./auth/resident-login";
import { createResidentSession, findResidentSession } from "./auth/resident-sessions";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { createPaymentIntent } from "./payments/intents";
import { handleWompiWebhook } from "./payments/webhook";
import {
  deleteResident,
  listDeactivatedResidents,
  listFreeLots,
  listResidents,
  previewResidentDeletion,
  reactivateResident,
} from "./residents";
import { ForbiddenError } from "./session";

const shared = sharedTestDb();

let sql: TestSql;
let db: Db;

const staff = (role: ProjectSession["role"] = "admin", over: Partial<ProjectSession> = {}): ProjectSession => ({
  authUserId: ADMIN,
  userName: "Ana",
  role,
  projectId: P1,
  projectName: "Proyecto A",
  ...over,
});

const LIMITS = { maxHours: 168, idleMinutes: 480 };
/** Abre una sesión del portal de Laura con ese lote y devuelve cómo comprobarla. */
async function lauraSession(lotId: string) {
  const { token } = await createResidentSession(db, { projectId: P1, residentId: R1, lotId, now: NOW, limits: LIMITS });
  return () => findResidentSession(db, { token, now: NOW, idleMinutes: LIMITS.idleMinutes });
}

const remove = (session: ProjectSession = staff(), residentId = R1) =>
  deleteResident({ db, session, now: NOW }, residentId);

async function rows<T>(statement: string): Promise<T[]> {
  return (await sql.query<T>(statement)).rows;
}

const lotStatus = async (id: string) =>
  (await rows<{ status: string }>(`select status from lots where id = '${id}'`))[0]?.status;

const auditActions = async () =>
  rows<{ action: string; entity_id: string; actor_user_id: string; before: Record<string, unknown>; after: Record<string, unknown> }>(
    `select action, entity_id, actor_user_id, \`before\`, \`after\` from audit_log order by action, entity_id`,
  );

/** Laura (R1) tiene L1 vendido; con `withL2` también L2. */
async function lauraOwns({ withL2 = false } = {}) {
  await sql.exec(`update lots set status = 'sold' where id = '${L1}';`);
  if (withL2) {
    await sql.exec(`
      update lots set status = 'sold' where id = '${L2}';
      insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P1}', '${L2}', '${R1}', 'tenant');
    `);
  }
}

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
});

describe("baja de residente", () => {
  it("con un lote: baja lógica, el lote queda sin residente y disponible, todo auditado", async () => {
    await lauraOwns();
    expect(await remove()).toEqual({ releasedLots: 1 });

    // La fila no se borra.
    const [laura] = await rows<{ deleted_at: Date | null; deleted_by: string | null }>(
      `select deleted_at, deleted_by from residents where id = '${R1}'`,
    );
    expect(laura?.deleted_at).toEqual(NOW);
    expect(laura?.deleted_by).toBe(ADMIN);
    expect(await rows(`select 1 from lot_residents where lot_id = '${L1}'`)).toEqual([]);
    expect(await lotStatus(L1)).toBe("available");

    const log = await auditActions();
    expect(log.map((e) => [e.action, e.entity_id, e.actor_user_id])).toEqual([
      ["lot.released", L1, ADMIN],
      ["resident.deleted", R1, ADMIN],
    ]);
    expect(log[0]).toMatchObject({
      before: { status: "sold", residentId: R1, relation: "owner" },
      after: { status: "available", residentId: null },
    });
    expect(log[1]).toMatchObject({
      before: { fullName: "Laura Gómez", lots: ["4-12:owner"], deletedAt: null },
      after: { lots: [], deletedAt: NOW.toISOString() },
    });
    // Ni cédula (ni sus últimos dígitos ni su hash) ni teléfono.
    const text = JSON.stringify(log);
    expect(text).not.toContain("4050");
    expect(text).not.toContain("a".repeat(64));
    expect(text).not.toMatch(/phone|document/i);
  });

  it("con varios lotes: todos quedan disponibles, cada uno con su registro", async () => {
    await lauraOwns({ withL2: true });
    expect(await remove()).toEqual({ releasedLots: 2 });
    expect(await lotStatus(L1)).toBe("available");
    expect(await lotStatus(L2)).toBe("available");
    expect(await rows(`select 1 from lot_residents where resident_id = '${R1}'`)).toEqual([]);
    const released = (await auditActions()).filter((e) => e.action === "lot.released");
    expect(released.map((e) => e.entity_id)).toEqual([L1, L2]);
    expect(released[1]).toMatchObject({ before: { status: "sold", relation: "tenant" }, after: { status: "available" } });
  });

  it("deja de salir en la lista y no se puede eliminar dos veces", async () => {
    await lauraOwns();
    await remove();
    const { rows: list, total } = await listResidents(db, staff(), { q: "", page: 1, inactivePage: 1 });
    expect(total).toBe(1);
    expect(list.map((r) => r.id)).toEqual([R2]);
    await expect(remove()).rejects.toThrow(/no existe en este proyecto/);
  });

  it("el lote se puede reasignar y la misma cédula puede volver como residente nuevo", async () => {
    await lauraOwns();
    await remove();
    expect((await listFreeLots(db, staff())).map((l) => l.id)).toContain(L1);
    await sql.exec(`
      insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P1}', '${L1}', '${R2}', 'owner');
      insert into residents (id, project_id, full_name, document_hash, document_last4) values
        (uuid(), '${P1}', 'Laura Gómez', '${"a".repeat(64)}', '4050');
    `);
    expect(await rows(`select resident_id from lot_residents where lot_id = '${L1}'`)).toEqual([{ resident_id: R2 }]);
  });

  it("dado de baja no puede ingresar al portal y su sesión abierta se corta", async () => {
    const secret = "d".repeat(32);
    await sql.exec(`update residents set document_hash = '${hashDocument(secret, "1020304050")}' where id = '${R1}'`);
    await lauraOwns();
    const deps = { db, secret, limits: { windowMinutes: 15, maxPerIp: 50, maxPerTarget: 50 }, now: () => NOW };
    const login = { projectId: P1, blockNumber: "4", lotNumber: "12", cedula: "1020304050" };
    expect(await authenticateResident(deps, login, "190.0.0.1")).not.toBeNull();
    const current = await lauraSession(L1);
    expect(await current()).not.toBeNull();

    await remove();
    expect(await authenticateResident(deps, login, "190.0.0.1")).toBeNull();
    expect(await current()).toBeNull();
    // La baja borró sus sesiones en la base.
    expect(await rows(`select id from resident_sessions where resident_id = '${R1}'`)).toEqual([]);

    // Aunque alguien lo volviera a enlazar al lote, sigue sin poder entrar.
    await sql.exec(`insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P1}', '${L1}', '${R1}', 'owner')`);
    expect(await authenticateResident(deps, login, "190.0.0.1")).toBeNull();
    expect(await current()).toBeNull();
  });

  it("conserva el historial de pagos enlazado al residente", async () => {
    await lauraOwns();
    await createPaymentIntent(db, residentSession(), { mode: "partial", amount: 100_000 }, { today: TODAY, now: NOW, newReference: () => "KP-1" });
    const tx = wompiTransaction({ id: "tx-KP-1", reference: "KP-1", amountInCents: 100_000 * 100 });
    const status = await handleWompiWebhook(
      db,
      signedWompiEvent({ ...tx, status: "APPROVED" }, { timestamp: Math.floor(NOW.getTime() / 1000) }),
      null,
      { eventsSecret: EVENTS_SECRET, environment: "sandbox", getTransaction: async () => tx },
    );
    expect(status).toBe(200);
    const history = `select p.amount, r.full_name from payments p
      join payment_intents i on i.project_id = p.project_id and i.id = p.intent_id
      join residents r on r.project_id = i.project_id and r.id = i.resident_id
      where p.lot_id = '${L1}'`;
    const before = await rows(history);
    expect(before).toHaveLength(1);

    await remove();
    expect(await rows(history)).toEqual(before);
  });

  it.each(["consejo", "contador"] as const)("%s no puede ver ni hacer la baja", async (role) => {
    await lauraOwns();
    await expect(previewResidentDeletion(db, staff(role), R1, TODAY)).rejects.toThrow(ForbiddenError);
    await expect(remove(staff(role))).rejects.toThrow(ForbiddenError);
    expect(await rows(`select 1 from residents where deleted_at is not null`)).toEqual([]);
    expect(await lotStatus(L1)).toBe("sold");
    expect(await auditActions()).toEqual([]);
  });

  it("superadmin también puede", async () => {
    await lauraOwns();
    expect(await remove(staff("superadmin"))).toEqual({ releasedLots: 1 });
  });

  it("aísla por proyecto: desde otro proyecto el residente no existe", async () => {
    await lauraOwns();
    const other = staff("admin", { projectId: P2, projectName: "Proyecto B" });
    await expect(previewResidentDeletion(db, other, R1, TODAY)).rejects.toThrow(/no existe en este proyecto/);
    await expect(remove(other)).rejects.toThrow(/no existe en este proyecto/);
    expect(await rows(`select 1 from residents where deleted_at is not null`)).toEqual([]);
    expect(await lotStatus(L1)).toBe("sold");
    expect(await auditActions()).toEqual([]);
  });
});

describe("saldos al dar de baja", () => {
  // L1: tres cuotas de 348.000 sin pagar y su mora al 18/12 (fixture de pagos).
  const L1_BALANCE = { ok: true, capital: 3 * 348_000, interest: 16_600 + 10_002 + 3_618, credit: 0 };

  it("el diálogo recibe el saldo de cada lote con el mismo cálculo del estado de cuenta", async () => {
    await lauraOwns({ withL2: true });
    const preview = await previewResidentDeletion(db, staff(), R1, TODAY);
    expect(preview).toEqual({
      fullName: "Laura Gómez",
      lots: [
        { lotId: L1, blockNumber: "4", lotNumber: "12", balance: L1_BALANCE },
        // L2 tiene una cuota de septiembre sin IBC registrado: no se inventa una cifra.
        { lotId: L2, blockNumber: "4", lotNumber: "13", balance: { ok: false, reason: expect.stringMatching(/IBC/) } },
      ],
    });
  });

  it("la baja se permite, el saldo sigue en el lote y queda auditado", async () => {
    await lauraOwns();
    await remove();
    const released = (await auditActions()).find((e) => e.action === "lot.released");
    expect(released?.before).toMatchObject({ balance: L1_BALANCE, balanceAsOf: TODAY });

    // El saldo no cambia con la baja: es del lote.
    await sql.exec(`insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P1}', '${L1}', '${R2}', 'owner')`);
    const pedro = await previewResidentDeletion(db, staff(), R2, TODAY);
    expect(pedro.lots[0]?.balance).toEqual(L1_BALANCE);
  });
});

describe("residentes desactivados", () => {
  const reactivate = (session: ProjectSession = staff(), lots = [{ lotId: L2, relation: "owner" as const }]) =>
    reactivateResident({ db, session, now: NOW }, R1, lots, { option: "none" });

  it("salen en su propia lista, solo los del proyecto, con el día de la baja", async () => {
    await lauraOwns();
    expect((await listDeactivatedResidents(db, staff(), 1)).rows).toEqual([]);
    await remove();
    expect(await listDeactivatedResidents(db, staff(), 1)).toEqual({
      rows: [{ id: R1, fullName: "Laura Gómez", documentLast4: "4050", deletedOn: TODAY }],
      total: 1,
      page: 1,
    });
    expect((await listDeactivatedResidents(db, staff("consejo", { projectId: P2 }), 1)).total).toBe(0);
  });

  it("se reactiva con un lote disponible: vuelve a la lista, el lote pasa a vendido y queda auditado", async () => {
    await lauraOwns();
    await remove();
    await reactivate();

    const [laura] = await rows<{ deleted_at: Date | null; deleted_by: string | null }>(
      `select deleted_at, deleted_by from residents where id = '${R1}'`,
    );
    expect(laura).toEqual({ deleted_at: null, deleted_by: null });
    expect(await lotStatus(L2)).toBe("sold");
    const { rows: list } = await listResidents(db, staff(), { q: "", page: 1, inactivePage: 1 });
    expect(list.find((r) => r.id === R1)?.lots.map((l) => l.lotId)).toEqual([L2]);
    expect((await listDeactivatedResidents(db, staff(), 1)).total).toBe(0);

    const log = await auditActions();
    expect(log.find((e) => e.action === "resident.reactivated")).toMatchObject({
      entity_id: R1,
      before: { deletedAt: NOW.toISOString(), lots: [] },
      after: { deletedAt: null, lots: ["4-13:owner"] },
    });
    expect(log.find((e) => e.action === "lot.assigned")).toMatchObject({ entity_id: L2 });
  });

  it("puede volver a ingresar al portal con su lote nuevo", async () => {
    await lauraOwns();
    await remove();
    await reactivate();
    expect(await (await lauraSession(L2))()).not.toBeNull();
  });

  it("exige al menos un lote disponible y sin residente", async () => {
    await lauraOwns();
    await remove();
    await expect(reactivate(staff(), [])).rejects.toThrow(/al menos un lote/);
    // L1 ya es de Pedro.
    await sql.exec(`
      update lots set status = 'sold' where id = '${L1}';
      insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P1}', '${L1}', '${R2}', 'owner');
    `);
    await expect(reactivate(staff(), [{ lotId: L1, relation: "owner" }])).rejects.toThrow(/asignado a otro residente/);
    // Todo o nada: sigue desactivado.
    expect((await listDeactivatedResidents(db, staff(), 1)).total).toBe(1);
  });

  it("no se reactiva si ya hay otro residente activo con su cédula", async () => {
    await lauraOwns();
    await remove();
    await sql.exec(`
      insert into residents (id, project_id, full_name, document_hash, document_last4) values
        (uuid(), '${P1}', 'Laura Gómez', '${"a".repeat(64)}', '4050');
    `);
    await expect(reactivate()).rejects.toThrow(/Ya hay un residente con esa cédula/);
    expect(await lotStatus(L2)).toBe("available");
  });

  it("no reactiva a un residente activo, de otro proyecto ni sin permiso", async () => {
    await expect(reactivate()).rejects.toThrow(/no está desactivado/);
    await lauraOwns();
    await remove();
    await expect(reactivate(staff("admin", { projectId: P2 }))).rejects.toThrow(/no está desactivado/);
    await expect(reactivate(staff("consejo"))).rejects.toThrow(ForbiddenError);
    await expect(reactivate(staff("contador"))).rejects.toThrow(ForbiddenError);
    expect((await listDeactivatedResidents(db, staff(), 1)).total).toBe(1);
  });
});
