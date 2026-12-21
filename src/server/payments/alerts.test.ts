import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";

import { AUTH_USER, L1, P1, P2, seedPaymentsFixture } from "@/test/payments-fixture";
import { createTestDb } from "@/test/pglite";

import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import { ForbiddenError } from "../session";

import { countOpenPaymentAlerts, listPaymentAlerts, reviewPaymentAlert } from "./alerts";

const A1 = "70000000-0000-4000-8000-000000000001";
const A2 = "70000000-0000-4000-8000-000000000002";
const L3 = "20000000-0000-4000-8000-000000000003";
const A_OTHER = "70000000-0000-4000-8000-000000000009";

let pg: PGlite;
let db: Db;

const staff = (role: ProjectSession["role"], over: Partial<ProjectSession> = {}): ProjectSession => ({
  authUserId: AUTH_USER,
  userName: "Ana",
  role,
  projectId: P1,
  projectName: "Proyecto A",
  ...over,
});

beforeEach(async () => {
  const test = await createTestDb();
  pg = test.pg;
  db = test.db;
  await seedPaymentsFixture(pg);
  await pg.exec(`
    insert into payment_alerts (id, project_id, lot_id, kind, provider_transaction_id, amount, expected_amount, created_at) values
      ('${A1}', '${P1}', '${L1}', 'credit', 'tx-1', 25000, null, '2026-12-18T15:00:00Z'),
      ('${A2}', '${P1}', '${L1}', 'mismatch', 'tx-2', 1000, 1074444, '2026-12-18T16:00:00Z'),
      ('${A_OTHER}', '${P2}', '${L3}', 'credit', 'tx-3', 5000, null, '2026-12-18T17:00:00Z');
  `);
});

describe("alertas de pagos", () => {
  it("lista solo las del proyecto de la sesión, pendientes primero, y cuenta las sin revisar", async () => {
    const alerts = await listPaymentAlerts(db, staff("consejo"));
    expect(alerts.map((a) => [a.id, a.kind, a.lotLabel, a.amount])).toEqual([
      [A2, "mismatch", "Manzana 4 · Lote 12", 1_000],
      [A1, "credit", "Manzana 4 · Lote 12", 25_000],
    ]);
    expect(await countOpenPaymentAlerts(db, staff("contador"))).toBe(2);
  });

  it("admin la marca como revisada una vez, con bitácora; queda al final de la lista", async () => {
    await reviewPaymentAlert(db, staff("admin"), { alertId: A2 });
    expect(await countOpenPaymentAlerts(db, staff("admin"))).toBe(1);
    expect((await listPaymentAlerts(db, staff("admin"))).map((a) => [a.id, a.reviewedAt !== null])).toEqual([
      [A1, false],
      [A2, true],
    ]);
    const audit = (await pg.query(`select project_id, action, actor_user_id, entity_id from audit_log`)).rows;
    expect(audit).toEqual([{ project_id: P1, action: "payment_alert.reviewed", actor_user_id: AUTH_USER, entity_id: A2 }]);
    await expect(reviewPaymentAlert(db, staff("admin"), { alertId: A2 })).rejects.toThrow("ya estaba revisada");
  });

  it("consejo y contador solo la ven; nadie revisa alertas de otro proyecto", async () => {
    await expect(reviewPaymentAlert(db, staff("consejo"), { alertId: A1 })).rejects.toThrow(ForbiddenError);
    await expect(reviewPaymentAlert(db, staff("contador"), { alertId: A1 })).rejects.toThrow(ForbiddenError);
    await expect(reviewPaymentAlert(db, staff("admin"), { alertId: A_OTHER })).rejects.toThrow("no existe");
    await expect(reviewPaymentAlert(db, staff("admin"), { alertId: "x" })).rejects.toThrow();
    expect(await countOpenPaymentAlerts(db, staff("admin"))).toBe(2);
  });

  it("la base no deja cambiar ni borrar una alerta", async () => {
    await expect(pg.exec(`update payment_alerts set amount = 1 where id = '${A1}'`)).rejects.toThrow("solo cambia su revisión");
    await expect(pg.exec(`delete from payment_alerts where id = '${A1}'`)).rejects.toThrow("no se borran");
  });
});
