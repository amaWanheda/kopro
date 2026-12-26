import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ADMIN_CONSENT_VERSION, DATA_CONSENT_VERSION } from "@/config/auth";
import { sharedTestDb, type TestSql } from "@/test/mariadb";

import { RESIDENT_SESSION_COOKIE } from "./cookie-options";
import {
  endResidentSession,
  getResidentSession,
  getResidentSessionPendingConsent,
  requireResidentSession,
  setResidentSessionCookie,
} from "./resident-session";
import {
  createResidentSession,
  findResidentSession,
  purgeExpiredResidentSessions,
  revokeResidentSessions,
} from "./resident-sessions";
import type { Db } from "./types";

const shared = sharedTestDb();

const state = vi.hoisted(() => ({
  db: null as unknown,
  cookies: new Map<string, { value: string; options?: object }>(),
}));

vi.mock("@/db/client", () => ({ getDb: () => state.db }));
vi.mock("next/cache", () => ({ io: async () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const cookie = state.cookies.get(name);
      return cookie ? { name, value: cookie.value } : undefined;
    },
    set: (name: string, value: string, options?: object) => void state.cookies.set(name, { value, options }),
    delete: ({ name }: { name: string }) => void state.cookies.delete(name),
  }),
}));

const C1 = "10000000-0000-4000-8000-000000000001";
const C2 = "10000000-0000-4000-8000-000000000002";
const U1 = "20000000-0000-4000-8000-000000000001";
const U2 = "20000000-0000-4000-8000-000000000002";
const U3 = "20000000-0000-4000-8000-000000000003";
const R1 = "30000000-0000-4000-8000-000000000001";
const R2 = "30000000-0000-4000-8000-000000000002";
const HASH = "a".repeat(64);
const LIMITS = { maxHours: 168, idleMinutes: 480 };
const NOW = new Date("2026-12-22T15:00:00Z");
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

let sql: TestSql;
let db: Db;

const open = (projectId: string, residentId: string, lotId: string, now = NOW) =>
  createResidentSession(db, { projectId, residentId, lotId, now, limits: LIMITS });
const find = (token: string, now = NOW) => findResidentSession(db, { token, now, idleMinutes: LIMITS.idleMinutes });
/** Autorización de datos de un residente: versión y medio (null para quitarla). */
const setConsent = (residentId: string, version: string | null, channel = "portal") =>
  sql.exec(
    version
      ? `update residents set data_consent_at = '2026-12-01 00:00:00', data_consent_version = '${version}', data_consent_channel = '${channel}' where id = '${residentId}'`
      : `update residents set data_consent_at = null, data_consent_version = null, data_consent_channel = null where id = '${residentId}'`,
  );
const sessionCount = async () =>
  (await sql.query<{ n: number }>(`select count(*) as n from resident_sessions`)).rows[0]?.n;

beforeEach(async () => {
  ({ sql, db } = await shared.fresh());
  state.db = db;
  state.cookies.clear();
  // La misma persona (cédula) en la misma manzana y lote de dos proyectos.
  await sql.exec(`
    insert into projects (id, name, nit) values ('${C1}', 'Proyecto A', '900123456'), ('${C2}', 'Proyecto B', '900654321');
    insert into lots (id, project_id, block_number, lot_number, area_m2, location) values
      ('${U1}', '${C1}', '4', '12', 100, 'middle'), ('${U2}', '${C2}', '4', '12', 100, 'middle'),
      ('${U3}', '${C1}', '4', '13', 100, 'middle');
    insert into residents (id, project_id, full_name, document_hash, document_last4, phone) values
      ('${R1}', '${C1}', 'Pedro Ruiz', '${HASH}', '0111', '+573007654321'),
      ('${R2}', '${C2}', 'Pedro Ruiz', '${HASH}', '0111', '+573007654321');
    insert into lot_residents (project_id, lot_id, resident_id, relation) values
      ('${C1}', '${U1}', '${R1}', 'owner'), ('${C1}', '${U3}', '${R1}', 'owner'), ('${C2}', '${U2}', '${R2}', 'owner');
  `);
  // Por defecto, con la versión vigente de la política aceptada.
  await setConsent(R1, DATA_CONSENT_VERSION);
  await setConsent(R2, DATA_CONSENT_VERSION);
});

describe("findResidentSession", () => {
  it("cada token abre solo el proyecto, residente y lote con los que se ingresó", async () => {
    const a = await open(C1, R1, U1);
    const b = await open(C2, R2, U2);
    expect(await find(a.token)).toMatchObject({
      projectId: C1,
      residentId: R1,
      lotId: U1,
      lotLabel: "Manzana 4 · Lote 12",
      dataConsentAccepted: true,
    });
    expect(await find(b.token)).toMatchObject({ projectId: C2, residentId: R2, lotId: U2 });
  });

  it("la base no deja abrir una sesión con un residente o un lote de otro proyecto", async () => {
    await expect(open(C1, R2, U1)).rejects.toThrow();
    await expect(open(C1, R1, U2)).rejects.toThrow();
  });

  it("rechaza tokens inventados, con otro formato o de la administración", async () => {
    expect(await find("x".repeat(43))).toBeNull();
    expect(await find("' or '1'='1")).toBeNull();
    expect(await find("inventada.firma")).toBeNull();
  });

  it("corta el acceso al desactivar el proyecto y borra la sesión", async () => {
    const { token } = await open(C1, R1, U1);
    await sql.exec(`update projects set status = 'inactive' where id = '${C1}'`);
    expect(await find(token)).toBeNull();
    expect(await sessionCount()).toBe(0);
  });

  it("corta el acceso si el residente ya no está asociado al lote", async () => {
    const { token } = await open(C1, R1, U1);
    await sql.exec(`delete from lot_residents where lot_id = '${U1}'`);
    expect(await find(token)).toBeNull();
  });

  it("vence por inactividad y por la vigencia máxima, aunque haya actividad", async () => {
    const idle = await open(C1, R1, U1);
    expect(await find(idle.token, minutes(LIMITS.idleMinutes - 1))).not.toBeNull();
    expect(await find(idle.token, minutes(2 * LIMITS.idleMinutes - 2))).not.toBeNull();
    expect(await find(idle.token, minutes(3 * LIMITS.idleMinutes))).toBeNull();

    const active = await open(C1, R1, U1);
    const maxMinutes = LIMITS.maxHours * 60;
    for (let m = 0; m < maxMinutes; m += LIMITS.idleMinutes - 1) {
      expect(await find(active.token, minutes(m))).not.toBeNull();
    }
    expect(await find(active.token, minutes(maxMinutes))).toBeNull();
  });

  it("guarda la última actividad como mucho una vez por minuto", async () => {
    const { token } = await open(C1, R1, U1);
    const lastActivity = async () =>
      (await sql.query<{ at: Date }>(`select last_activity_at as at from resident_sessions`)).rows[0]?.at.getTime();
    await find(token, new Date(NOW.getTime() + 30_000));
    expect(await lastActivity()).toBe(NOW.getTime());
    await find(token, minutes(5));
    expect(await lastActivity()).toBe(minutes(5).getTime());
  });

  it("al desvincularlo de un lote cierra solo las sesiones de ese lote", async () => {
    const lot1 = await open(C1, R1, U1);
    const lot3 = await open(C1, R1, U3);
    await revokeResidentSessions(db, { projectId: C1, residentId: R1, lotIds: [U1] });
    expect(await find(lot1.token)).toBeNull();
    expect(await find(lot3.token)).not.toBeNull();
    // Filtra por proyecto: no toca las de otro aunque el id coincida.
    await revokeResidentSessions(db, { projectId: C2, residentId: R1 });
    expect(await find(lot3.token)).not.toBeNull();
  });
});

describe("cookie del portal", () => {
  it("abre el portal con la cookie del residente y cerrar sesión la revoca en la base", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    try {
      const { token, expiresAt } = await open(C1, R1, U1);
      await setResidentSessionCookie(token, expiresAt);
      expect(state.cookies.get(RESIDENT_SESSION_COOKIE)?.options).toMatchObject({
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        expires: expiresAt,
      });
      expect(await getResidentSession()).toMatchObject({ projectId: C1, residentId: R1 });

      await endResidentSession();
      expect(state.cookies.has(RESIDENT_SESSION_COOKIE)).toBe(false);
      expect(await sessionCount()).toBe(0);
      // Aunque alguien hubiera copiado la cookie, ya no sirve.
      state.cookies.set(RESIDENT_SESSION_COOKIE, { value: token });
      expect(await getResidentSession()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("la cookie de la administración no abre el portal", async () => {
    state.cookies.set("kopro.session_token", { value: "token-de-better-auth.firma" });
    expect(await getResidentSession()).toBeNull();
  });
});

describe("autorización de datos", () => {
  // getResidentSession usa la hora real: se fija en la de las sesiones abiertas.
  beforeEach(() => void vi.useFakeTimers({ now: NOW, toFake: ["Date"] }));
  afterEach(() => void vi.useRealTimers());

  it.each([
    ["sin autorización", null, "portal"],
    ["con la versión anterior", "ingreso-v1", "portal"],
    ["registrada por la administración", ADMIN_CONSENT_VERSION, "paper"],
  ])("%s: la sesión sirve solo para la pantalla de autorización", async (_case, version, channel) => {
    await setConsent(R1, version, channel);
    const { token } = await open(C1, R1, U1);
    expect(await find(token)).toMatchObject({ residentId: R1, dataConsentAccepted: false });

    state.cookies.set(RESIDENT_SESSION_COOKIE, { value: token });
    expect(await getResidentSessionPendingConsent()).toMatchObject({ residentId: R1, dataConsentAccepted: false });
    expect(await getResidentSession()).toBeNull();
    await expect(requireResidentSession()).rejects.toThrow("redirect:/autorizacion");
    // La sesión sigue abierta: no se borra por falta de autorización.
    expect(await sessionCount()).toBe(1);
  });

  it("con la versión vigente abre el portal", async () => {
    const { token } = await open(C1, R1, U1);
    state.cookies.set(RESIDENT_SESSION_COOKIE, { value: token });
    expect(await requireResidentSession()).toMatchObject({ residentId: R1, dataConsentAccepted: true });
  });

  it("sin sesión, requireResidentSession lleva al ingreso", async () => {
    await expect(requireResidentSession()).rejects.toThrow(/^redirect:\/$/);
  });
});

describe("purgeExpiredResidentSessions", () => {
  it("borra solo las vencidas por tiempo o por inactividad", async () => {
    const current = await open(C1, R1, U1, minutes(10));
    await open(C1, R1, U1, minutes(-LIMITS.idleMinutes));
    await open(C2, R2, U2, minutes(-LIMITS.maxHours * 60));
    await purgeExpiredResidentSessions(db, minutes(10), LIMITS.idleMinutes);
    expect(await sessionCount()).toBe(1);
    expect(await find(current.token, minutes(10))).not.toBeNull();
  });
});
