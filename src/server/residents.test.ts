import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createResidentSchema,
  residentFiltersSchema,
  residentSearchTerm,
  updateResidentSchema,
} from "@/lib/validation/resident";
import { sharedPanelDb, LOT_1, LOT_OTHER_PROJECT, P1, P2, panelSession } from "@/test/panel";

import { createResidentSession, findResidentSession } from "./auth/resident-sessions";
import { openResidentDocument } from "./crypto/pii";
import { createResident, listFreeLots, listResidents, previewResidentUpdate, updateResident } from "./residents";
import { ForbiddenError } from "./session";

const panelDb = sharedPanelDb();

const CEDULA = "1020304050";
/** En P1: la 4-12 (LOT_1) está vendida sin residente (datos viejos); la 10-2 y la 4-2 están disponibles. */
const LOT_10_2 = "20000000-0000-4000-8000-000000000002";
const LOT_4_2 = "20000000-0000-4000-8000-000000000003";
const form = {
  fullName: "María Gómez",
  cedula: CEDULA,
  phone: "300 123 4567",
  email: "maria@correo.co",
  consentDate: "2026-12-01",
  consentChannel: "paper",
  lots: [{ lotId: LOT_10_2, relation: "owner" }],
};
const create = (over: object = {}) => createResidentSchema.parse({ ...form, ...over });
const update = (over: object = {}) => updateResidentSchema.parse({ ...form, cedula: "", ...over });
const filters = (q = "") => residentFiltersSchema.parse({ q });

let ctx: Awaited<ReturnType<typeof panelDb.fresh>>;
const deps = (role: Parameters<typeof panelSession>[0] = "admin", projectId = P1) => ({
  db: ctx.db,
  session: panelSession(role, projectId),
  secret: "s".repeat(32),
  now: new Date("2026-12-16T15:00:00Z"),
});
beforeEach(async () => {
  ctx = await panelDb.fresh();
});
const status = async (lotId: string) =>
  (await ctx.sql.query<{ status: string }>(`select status from lots where id = '${lotId}'`)).rows[0]?.status;

describe("validación", () => {
  const messageOf = (over: object) =>
    createResidentSchema.safeParse({ ...form, ...over }).error?.issues[0]?.message;

  it("teléfono y correo son opcionales; el celular queda en E.164", () => {
    expect(create({ phone: "", email: " " })).toMatchObject({ phone: null, email: null });
    expect(create().phone).toBe("+573001234567");
    expect(create({ phone: "+1 (202) 555-0100" }).phone).toBe("+12025550100");
    expect(messageOf({ phone: "123" })).toMatch(/celular/);
  });

  it("exige la autorización de datos: fecha no futura y medio", () => {
    expect(messageOf({ consentDate: "" })).toMatch(/fecha/);
    expect(messageOf({ consentDate: "2999-01-01" })).toMatch(/futura/);
    expect(messageOf({ consentChannel: undefined })).toMatch(/medio/);
  });

  it("exige al menos un lote elegido de la lista y sin repetir", () => {
    expect(messageOf({ lots: [] })).toMatch(/al menos un lote/);
    expect(messageOf({ lots: undefined })).toMatch(/al menos un lote/);
    expect(messageOf({ lots: [{ lotId: "", relation: "owner" }] })).toMatch(/Elige el lote/);
    expect(messageOf({ lots: [...form.lots, { lotId: LOT_10_2, relation: "tenant" }] })).toMatch(
      /repetido/,
    );
  });

  it("la búsqueda nunca conserva la cédula completa", () => {
    expect(residentSearchTerm(CEDULA)).toBe("4050");
    expect(residentSearchTerm("1.020.304.050")).toBe("4050");
    expect(filters(CEDULA).q).toBe("4050");
    expect(residentSearchTerm(" Gómez ")).toBe("Gómez");
  });
});

describe("createResident", () => {
  it("guarda la cédula solo como hash y la lista sale enmascarada", async () => {
    await createResident(deps(), create());
    const { rows } = await listResidents(ctx.db, panelSession("consejo"), filters());
    expect(rows).toMatchObject([
      {
        fullName: "María Gómez",
        documentLast4: "4050",
        consentDate: "2026-12-01",
        consentChannel: "paper",
        lots: [{ lotId: LOT_10_2, blockNumber: "10", lotNumber: "2", relation: "owner" }],
      },
    ]);
    expect(JSON.stringify(rows)).not.toContain(CEDULA);
    const stored = await ctx.sql.query(`select * from residents`);
    expect(JSON.stringify(stored.rows)).not.toContain(CEDULA);
  });

  it("audita el alta y la asignación sin cédula, teléfono ni correo", async () => {
    const id = await createResident(deps(), create());
    const log = await ctx.audit();
    expect(log).toMatchObject([
      {
        project_id: P1,
        action: "lot.assigned",
        entity_id: LOT_10_2,
        before: { status: "available", residentId: null },
        after: { status: "sold", residentId: id, relation: "owner" },
      },
      { project_id: P1, action: "resident.created", entity_id: id, after: { hasPhone: true, lots: ["10-2:owner"] } },
    ]);
    expect(JSON.stringify(log)).not.toMatch(/1020304050|4050|3001234567|maria@/);
  });

  it("el lote asignado pasa a vendido en la misma transacción", async () => {
    await createResident(deps(), create());
    expect(await status(LOT_10_2)).toBe("sold");
  });

  it("rechaza un lote que ya tiene otro residente, sin crear nada", async () => {
    await createResident(deps(), create());
    const before = await ctx.audit();
    await expect(
      createResident(deps(), create({ cedula: "79000111", fullName: "Pedro Ruiz" })),
    ).rejects.toThrow("La manzana 10, lote 2 ya está asignado a otro residente.");
    expect((await ctx.sql.query(`select 1 from residents`)).rows).toHaveLength(1);
    expect(await ctx.audit()).toEqual(before);
  });

  it("asigna un lote vendido sin residente (datos viejos) para corregirlo", async () => {
    const lots = [{ lotId: LOT_1, relation: "owner" }];
    const id = await createResident(deps(), create({ lots }));
    expect(await status(LOT_1)).toBe("sold");
    expect((await ctx.audit()).find((a) => a.action === "lot.assigned")).toMatchObject({
      entity_id: LOT_1,
      before: { status: "sold", residentId: null },
      after: { status: "sold", residentId: id },
    });
  });

  it("la base impide dos residentes en el mismo lote aunque falle la validación", async () => {
    const id = await createResident(deps(), create());
    const other = await createResident(deps(), create({ cedula: "79000111", lots: [{ lotId: LOT_4_2, relation: "owner" }] }));
    expect(id).not.toBe(other);
    await expect(
      ctx.sql.query(
        `insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P1}', '${LOT_10_2}', '${other}', 'tenant')`,
      ),
    ).rejects.toThrow(/lot_residents_project_lot_unique/);
  });

  it("dos altas a la vez con el mismo lote: solo una lo obtiene", async () => {
    const results = await Promise.allSettled([
      createResident(deps(), create()),
      createResident(deps(), create({ cedula: "79000111", fullName: "Pedro Ruiz" })),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")?.reason).toMatchObject({
      message: expect.stringMatching(/ya está asignado a otro residente/),
    });
  });

  it("rechaza cédula repetida en el proyecto, pero la permite en otro", async () => {
    await createResident(deps(), create());
    await expect(createResident(deps(), create())).rejects.toThrow(/Ya hay un residente/);
    await createResident(deps("admin", P2), create({ lots: [{ lotId: LOT_OTHER_PROJECT, relation: "owner" }] }));
  });

  it("solo asocia lotes del proyecto de la sesión", async () => {
    // La 10-2 es de P1: desde P2 no existe, aunque llegue su id.
    await expect(createResident(deps("admin", P2), create())).rejects.toThrow(/no existe en este proyecto/);
    const other = [{ lotId: LOT_OTHER_PROJECT, relation: "owner" }];
    await expect(createResident(deps(), create({ lots: other }))).rejects.toThrow(/no existe en este proyecto/);
    expect((await ctx.sql.query(`select 1 from residents`)).rows).toHaveLength(0);
    expect(await status(LOT_OTHER_PROJECT)).toBe("available");
    // En P2 su propia 4-12 sí se asigna.
    await createResident(deps("admin", P2), create({ lots: other }));
    expect(await status(LOT_OTHER_PROJECT)).toBe("sold");
  });

  it("el medio portal no se puede registrar desde el panel", async () => {
    await expect(createResident(deps(), create({ consentChannel: "portal" }))).rejects.toThrow(/Portal/);
  });
});

describe("updateResident", () => {
  it("al quitarle un lote cierra en la base sus sesiones del portal con ese lote", async () => {
    const id = await createResident(deps(), create({ lots: [{ lotId: LOT_10_2, relation: "owner" }, { lotId: LOT_4_2, relation: "owner" }] }));
    const open = async (lotId: string) =>
      (
        await createResidentSession(ctx.db, {
          projectId: P1,
          residentId: id,
          lotId,
          now: new Date(),
          limits: { maxHours: 168, idleMinutes: 480 },
        })
      ).token;
    const removedLot = await open(LOT_10_2);
    const keptLot = await open(LOT_4_2);
    await updateResident(deps(), id, update({ lots: [{ lotId: LOT_4_2, relation: "owner" }] }), undefined, ["release"]);
    const lotsWithSession = (await ctx.sql.query<{ lot_id: string }>(`select lot_id from resident_sessions`)).rows;
    expect(lotsWithSession).toEqual([{ lot_id: LOT_4_2 }]);
    const find = (token: string) => findResidentSession(ctx.db, { token, now: new Date(), idleMinutes: 480 });
    expect(await find(removedLot)).toBeNull();
    expect(await find(keptLot)).not.toBeNull();
  });

  it("guarda la cédula cifrada al crear y la reemplaza al cambiar la cédula", async () => {
    const key = Buffer.alloc(32, 6);
    const keyring = new Map([[1, key]]);
    vi.stubEnv("PII_ENCRYPTION_KEY", key.toString("base64"));
    try {
      const id = await createResident(deps(), create());
      const sealed = async () =>
        (await ctx.sql.query<{ s: string }>(`select document_encrypted s from residents where id = ?`, [id])).rows[0]?.s ?? "";
      const open = async () => openResidentDocument({ projectId: P1, residentId: id }, await sealed(), keyring);
      expect(await open()).toBe(CEDULA);

      const first = await sealed();
      await updateResident(deps(), id, update({ phone: "" }));
      expect(await sealed()).toBe(first);

      await updateResident(deps(), id, update({ cedula: "79000111" }));
      expect(await open()).toBe("79000111");
      expect(JSON.stringify(await ctx.audit())).not.toMatch(/1020304050|79000111/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("conserva la cédula en blanco, cambia lotes y audita antes/después", async () => {
    const id = await createResident(deps(), create());
    const hash = async () =>
      (await ctx.sql.query<{ h: string }>(`select document_hash h from residents`)).rows[0]?.h;
    const before = await hash();
    const lots = [
      { lotId: LOT_4_2, relation: "tenant" },
      { lotId: LOT_10_2, relation: "owner" },
    ];
    await updateResident(deps(), id, update({ lots, phone: "" }));
    expect(await hash()).toBe(before);
    const log = await ctx.audit();
    expect(log.find((a) => a.action === "resident.updated")).toMatchObject({
      before: { lots: ["10-2:owner"] },
      after: {
        lots: ["10-2:owner", "4-2:tenant"],
        documentChanged: false,
        phoneChanged: true,
        emailChanged: false,
      },
    });
    // Solo el lote nuevo se asigna (y se vende); el que ya tenía no se vuelve a auditar.
    expect(log.filter((a) => a.action === "lot.assigned").map((a) => a.entity_id)).toEqual([LOT_10_2, LOT_4_2]);
    expect(await status(LOT_4_2)).toBe("sold");
  });

  it("rechaza al editar un lote que ya tiene otro residente, sin cambiar nada", async () => {
    const maria = await createResident(deps(), create());
    const pedro = await createResident(
      deps(),
      create({ cedula: "79000111", fullName: "Pedro Ruiz", lots: [{ lotId: LOT_4_2, relation: "owner" }] }),
    );
    const before = await ctx.audit();
    const lots = [
      { lotId: LOT_4_2, relation: "owner" },
      { lotId: LOT_10_2, relation: "owner" },
    ];
    await expect(
      updateResident(deps(), pedro, update({ fullName: "Pedro R.", lots })),
    ).rejects.toThrow("La manzana 10, lote 2 ya está asignado a otro residente.");
    expect(await ctx.audit()).toEqual(before);
    const links = await ctx.sql.query<{ lot_id: string; resident_id: string }>(
      `select lot_id, resident_id from lot_residents order by lot_id`,
    );
    expect(links.rows).toEqual([
      { lot_id: LOT_10_2, resident_id: maria },
      { lot_id: LOT_4_2, resident_id: pedro },
    ]);
  });

  it("al editar asigna un lote vendido sin residente y conserva los que ya tenía", async () => {
    const id = await createResident(deps(), create());
    // La 10-2 ya está vendida (es suya): seguir teniéndola no es un error.
    await updateResident(deps(), id, update({ fullName: "María G." }));
    const lots = [...form.lots, { lotId: LOT_1, relation: "owner" }];
    await updateResident(deps(), id, update({ lots }));
    expect(await status(LOT_1)).toBe("sold");
    expect((await listResidents(ctx.db, panelSession("admin"), filters())).rows[0]?.lots).toHaveLength(2);
  });

  it("quitarle a un lote su último residente lo pasa a disponible en la misma operación, auditado", async () => {
    const id = await createResident(
      deps(),
      create({ lots: [...form.lots, { lotId: LOT_4_2, relation: "owner" }] }),
    );
    await updateResident(deps(), id, update(), undefined, ["release"]);
    const log = await ctx.audit();
    expect(log.find((a) => a.action === "lot.unassigned")).toMatchObject({
      entity_id: LOT_4_2,
      before: { status: "sold", residentId: id, relation: "owner", balance: { ok: true } },
      after: { status: "available", residentId: null },
    });
    expect(await status(LOT_4_2)).toBe("available");
    expect(await status(LOT_10_2)).toBe("sold");
    expect(JSON.stringify(log)).not.toMatch(/1020304050/);
  });

  it("avisa antes qué lotes pasarán a disponible y con qué saldo; sin confirmarlo no guarda nada", async () => {
    const id = await createResident(
      deps(),
      create({ lots: [...form.lots, { lotId: LOT_4_2, relation: "owner" }] }),
    );
    await ctx.sql.exec(`
      insert into ibc_rates (month, rate_pct, recorded_by) values ('2026-12-01', 16.6667, '90000000-0000-4000-8000-000000000001');
      insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by, created_at) values
        (uuid(), '${P1}', '${LOT_4_2}', '2026-12-01', 'ordinary', 348000, 'Acta 12', '90000000-0000-4000-8000-000000000001', '2026-12-01 12:00:00');
    `);
    const before = await ctx.audit();
    expect(await previewResidentUpdate(ctx.db, panelSession("admin"), id, update(), "2026-12-18")).toEqual([
      {
        kind: "release",
        message:
          "La manzana 4, lote 2 quedará sin residente y sin propietario. El lote queda sin propietario, con una deuda de $351.618 (capital $348.000, mora $3.618). El próximo residente asignado la recibirá.",
      },
    ]);
    // Sin cambios de lotes no hay aviso.
    expect(
      await previewResidentUpdate(ctx.db, panelSession("admin"), id, update({ lots: [...form.lots, { lotId: LOT_4_2, relation: "owner" }] }), "2026-12-18"),
    ).toEqual([]);
    await expect(updateResident(deps(), id, update())).rejects.toThrow(/Revisa los avisos/);
    expect(await status(LOT_4_2)).toBe("sold");
    expect(await ctx.audit()).toEqual(before);
  });

  it("cambiar un lote por otro: el que deja pasa a disponible y el nuevo a vendido", async () => {
    const id = await createResident(deps(), create());
    await updateResident(deps(), id, update({ lots: [{ lotId: LOT_4_2, relation: "owner" }] }), undefined, ["release"]);
    expect(await status(LOT_10_2)).toBe("available");
    expect(await status(LOT_4_2)).toBe("sold");
  });

  it("no registra nada si no hubo cambios y respeta la autorización dada en el portal", async () => {
    const id = await createResident(deps(), create());
    await updateResident(deps(), id, update());
    expect((await ctx.audit()).map((a) => a.action)).toEqual(["lot.assigned", "resident.created"]);

    await ctx.sql.exec(
      `update residents set data_consent_channel = 'portal', data_consent_version = 'ingreso-v1'`,
    );
    await updateResident(deps(), id, update({ consentChannel: "portal", fullName: "María G." }));
    const { rows } = await ctx.sql.query<{ v: string }>(`select data_consent_version v from residents`);
    expect(rows).toEqual([{ v: "ingreso-v1" }]);
  });

  it("no edita un residente de otro proyecto", async () => {
    const lots = [{ lotId: LOT_OTHER_PROJECT, relation: "owner" }];
    const id = await createResident(deps("admin", P2), create({ lots }));
    await expect(updateResident(deps(), id, update({ lots }))).rejects.toThrow(/no existe en este proyecto/);
    expect((await listResidents(ctx.db, panelSession("admin"), filters())).total).toBe(0);
  });
});

it.each(["consejo", "contador"] as const)("%s solo lee residentes", async (role) => {
  const id = await createResident(deps(), create());
  const free = [{ lotId: LOT_4_2, relation: "owner" }];
  await expect(createResident(deps(role), create({ cedula: "79000111", lots: free }))).rejects.toThrow(ForbiddenError);
  await expect(updateResident(deps(role), id, update({ lots: free }))).rejects.toThrow(ForbiddenError);
  await expect(listFreeLots(ctx.db, panelSession(role))).rejects.toThrow(ForbiddenError);
  expect((await listResidents(ctx.db, panelSession(role), filters())).total).toBe(1);
  expect(await status(LOT_4_2)).toBe("available");
});

describe("listFreeLots", () => {
  it("solo lista los lotes sin residente del proyecto de la sesión (también los vendidos sin él)", async () => {
    expect(await listFreeLots(ctx.db, panelSession("admin"))).toEqual([
      { id: LOT_4_2, blockNumber: "4", lotNumber: "2" },
      { id: LOT_1, blockNumber: "4", lotNumber: "12" },
      { id: LOT_10_2, blockNumber: "10", lotNumber: "2" },
    ]);
    await createResident(deps(), create());
    expect(await listFreeLots(ctx.db, panelSession("admin"))).toEqual([
      { id: LOT_4_2, blockNumber: "4", lotNumber: "2" },
      { id: LOT_1, blockNumber: "4", lotNumber: "12" },
    ]);
    expect(await listFreeLots(ctx.db, panelSession("admin", P2))).toEqual([
      { id: LOT_OTHER_PROJECT, blockNumber: "4", lotNumber: "12" },
    ]);
  });

  it("no lista un lote disponible que ya tiene residente (datos viejos)", async () => {
    const id = await createResident(deps(), create());
    await ctx.sql.exec(`update lots set status = 'available' where id = '${LOT_10_2}'`);
    expect((await listFreeLots(ctx.db, panelSession("admin"))).map((l) => l.id)).toEqual([LOT_4_2, LOT_1]);
    // Y si se lo asigna a otro, sigue rechazado.
    await expect(
      createResident(deps(), create({ cedula: "79000111" })),
    ).rejects.toThrow(/ya está asignado a otro residente/);
    expect(id).toBeTruthy();
  });
});

it.each([
  ["gomez", 1],
  ["MARIA", 1],
  ["50", 1],
  ["4051", 0],
  ["%", 0],
])("busca %s", async (q, total) => {
  await createResident(deps(), create());
  expect((await listResidents(ctx.db, panelSession("admin"), filters(q))).total).toBe(total);
});
