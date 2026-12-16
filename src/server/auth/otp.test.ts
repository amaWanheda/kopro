import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";

import { OTP_CONFIG } from "@/config/auth";
import type { OtpMessage, OtpSender } from "@/server/messaging/otp-sender";
import { createTestDb } from "@/test/pglite";

import { hashDocument } from "./crypto";
import { requestOtp, resendOtp, verifyOtp, type OtpDeps } from "./otp";
import { recordResidentLogin } from "./resident-login";
import type { Db } from "./types";

const DOC_SECRET = "d".repeat(32);
const OTP_SECRET = "o".repeat(32);

const C1 = "10000000-0000-4000-8000-000000000001";
const C2 = "10000000-0000-4000-8000-000000000002";
const U1 = "20000000-0000-4000-8000-000000000001"; // C1, torre 4, 802
const U2 = "20000000-0000-4000-8000-000000000002"; // C1, sin torre, 12
const U3 = "20000000-0000-4000-8000-000000000003"; // C2, torre 4, 802
const R1 = "30000000-0000-4000-8000-000000000001"; // Laura, C1
const R2 = "30000000-0000-4000-8000-000000000002"; // Pedro, C1 y C2 (misma cédula)
const R3 = "30000000-0000-4000-8000-000000000003"; // Pedro en C2
const AUTH_USER = "90000000-0000-4000-8000-000000000001";

const LAURA = "1020304050";
const PEDRO = "79000111";

class FakeSender implements OtpSender {
  sent: OtpMessage[] = [];
  async send(message: OtpMessage) {
    this.sent.push(message);
  }
  get last(): OtpMessage {
    const m = this.sent.at(-1);
    if (!m) throw new Error("No se envió nada");
    return m;
  }
}

let pg: PGlite;
let db: Db;
let sender: FakeSender;
let clock: Date;
let deps: OtpDeps;

const advance = (seconds: number) => {
  clock = new Date(clock.getTime() + seconds * 1000);
};

beforeEach(async () => {
  ({ pg, db } = await createTestDb());
  sender = new FakeSender();
  clock = new Date("2026-12-16T15:00:00Z");
  deps = { db, sender, documentSecret: DOC_SECRET, otpSecret: OTP_SECRET, now: () => clock };

  const h = (c: string) => hashDocument(DOC_SECRET, c);
  await pg.exec(`
    insert into auth.users (id) values ('${AUTH_USER}');
    insert into conjuntos (id, name, nit) values
      ('${C1}', 'Conjunto A', '900123456'),
      ('${C2}', 'Conjunto B', '900654321');
    insert into units (id, conjunto_id, tower, number) values
      ('${U1}', '${C1}', '4', '802'),
      ('${U2}', '${C1}', null, '12'),
      ('${U3}', '${C2}', '4', '802');
    insert into residents (id, conjunto_id, full_name, document_hash, document_last4, phone) values
      ('${R1}', '${C1}', 'Laura Gómez', '${h(LAURA)}', '4050', '+573001234567'),
      ('${R2}', '${C1}', 'Pedro Ruiz', '${h(PEDRO)}', '0111', '+573007654321'),
      ('${R3}', '${C2}', 'Pedro Ruiz', '${h(PEDRO)}', '0111', '+573007654321');
    insert into unit_residents (conjunto_id, unit_id, resident_id, relation) values
      ('${C1}', '${U1}', '${R1}', 'owner'),
      ('${C1}', '${U2}', '${R1}', 'owner'),
      ('${C1}', '${U1}', '${R2}', 'tenant'),
      ('${C2}', '${U3}', '${R3}', 'owner');
  `);
});

const laura = { cedula: LAURA, tower: "4", unit: "802" };

async function countRows(table: string): Promise<number> {
  const r = await pg.query<{ n: number }>(`select count(*)::int as n from ${table}`);
  return r.rows[0]?.n ?? 0;
}

describe("requestOtp", () => {
  it("envía el código por WhatsApp cuando cédula y apartamento coinciden", async () => {
    const r = await requestOtp(deps, laura);
    expect(r.status).toBe("sent");
    expect(sender.last).toMatchObject({ channel: "whatsapp", to: "+573001234567" });
    expect(sender.last.code).toMatch(/^\d{6}$/);

    const row = await pg.query<{ code_hash: string; unit_id: string; expires_at: Date }>(
      `select code_hash, unit_id, expires_at from otp_challenges where id = $1`,
      [r.challengeId],
    );
    expect(row.rows[0]?.unit_id).toBe(U1);
    // El código nunca se guarda en claro.
    expect(row.rows[0]?.code_hash).not.toContain(sender.last.code);
    expect(row.rows[0]?.expires_at.getTime()).toBe(
      clock.getTime() + OTP_CONFIG.ttlMinutes * 60_000,
    );
  });

  it("deja rastro en audit_log sin el teléfono ni el código", async () => {
    await requestOtp(deps, laura);
    const r = await pg.query<{ action: string; after: unknown }>(
      `select action, after from audit_log`,
    );
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]?.action).toBe("auth.otp_requested");
    const after = JSON.stringify(r.rows[0]?.after);
    expect(after).not.toContain("3001234567");
    expect(after).not.toContain(sender.last.code);
  });

  it("no envía nada si la cédula no corresponde al apartamento", async () => {
    const r = await requestOtp(deps, { cedula: LAURA, tower: "9", unit: "802" });
    expect(r.status).toBe("not_found");
    expect(r.challengeId).toMatch(/^[0-9a-f-]{36}$/);
    expect(sender.sent).toHaveLength(0);
    expect(await countRows("otp_challenges")).toBe(0);
  });

  it("no envía nada con una cédula desconocida", async () => {
    const r = await requestOtp(deps, { cedula: "11111111", tower: "4", unit: "802" });
    expect(r.status).toBe("not_found");
    expect(sender.sent).toHaveLength(0);
  });

  it("encuentra unidades sin torre", async () => {
    const r = await requestOtp(deps, { cedula: LAURA, tower: null, unit: "12" });
    expect(r.status).toBe("sent");
    const row = await pg.query<{ unit_id: string }>(
      `select unit_id from otp_challenges where id = $1`,
      [r.challengeId],
    );
    expect(row.rows[0]?.unit_id).toBe(U2);
  });

  it("no confunde una unidad sin torre con una que sí tiene", async () => {
    const r = await requestOtp(deps, { cedula: LAURA, tower: null, unit: "802" });
    expect(r.status).toBe("not_found");
  });

  it("no adivina si la misma cédula y apartamento existen en dos conjuntos", async () => {
    const r = await requestOtp(deps, { cedula: PEDRO, tower: "4", unit: "802" });
    expect(r.status).toBe("ambiguous");
    expect(sender.sent).toHaveLength(0);
  });

  it("exige esperar entre envíos", async () => {
    expect((await requestOtp(deps, laura)).status).toBe("sent");
    advance(OTP_CONFIG.resendCooldownSeconds - 1);
    expect((await requestOtp(deps, laura)).status).toBe("rate_limited");
    advance(1);
    expect((await requestOtp(deps, laura)).status).toBe("sent");
    expect(sender.sent).toHaveLength(2);
  });

  it("limita los códigos por hora y libera la ventana después", async () => {
    for (let i = 0; i < OTP_CONFIG.maxCodesPerWindow; i++) {
      expect((await requestOtp(deps, laura)).status).toBe("sent");
      advance(OTP_CONFIG.resendCooldownSeconds);
    }
    expect((await requestOtp(deps, laura)).status).toBe("rate_limited");
    advance(OTP_CONFIG.windowMinutes * 60);
    expect((await requestOtp(deps, laura)).status).toBe("sent");
  });
});

describe("verifyOtp", () => {
  it("acepta el código correcto una sola vez", async () => {
    const { challengeId } = await requestOtp(deps, laura);
    const code = sender.last.code;
    expect(await verifyOtp(deps, challengeId, code)).toEqual({
      ok: true,
      conjuntoId: C1,
      residentId: R1,
      unitId: U1,
    });
    expect(await verifyOtp(deps, challengeId, code)).toEqual({ ok: false, reason: "invalid" });
  });

  it("rechaza un código incorrecto", async () => {
    const { challengeId } = await requestOtp(deps, laura);
    const wrong = sender.last.code === "000000" ? "111111" : "000000";
    expect(await verifyOtp(deps, challengeId, wrong)).toEqual({ ok: false, reason: "invalid" });
  });

  it("bloquea el reto al agotar los intentos, aunque después llegue el código correcto", async () => {
    const { challengeId } = await requestOtp(deps, laura);
    const code = sender.last.code;
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 1; i < OTP_CONFIG.maxVerifyAttempts; i++) {
      expect((await verifyOtp(deps, challengeId, wrong)).ok).toBe(false);
    }
    expect(await verifyOtp(deps, challengeId, wrong)).toEqual({ ok: false, reason: "locked" });
    expect(await verifyOtp(deps, challengeId, code)).toEqual({ ok: false, reason: "locked" });

    const r = await pg.query<{ attempts: number }>(
      `select attempts from otp_challenges where id = $1`,
      [challengeId],
    );
    expect(r.rows[0]?.attempts).toBe(OTP_CONFIG.maxVerifyAttempts);
  });

  it("respeta el límite con intentos en paralelo", async () => {
    const { challengeId } = await requestOtp(deps, laura);
    const wrong = sender.last.code === "000000" ? "111111" : "000000";
    await Promise.all(Array.from({ length: 12 }, () => verifyOtp(deps, challengeId, wrong)));
    const r = await pg.query<{ attempts: number }>(
      `select attempts from otp_challenges where id = $1`,
      [challengeId],
    );
    expect(r.rows[0]?.attempts).toBe(OTP_CONFIG.maxVerifyAttempts);
  });

  it("rechaza un código vencido", async () => {
    const { challengeId } = await requestOtp(deps, laura);
    const code = sender.last.code;
    advance(OTP_CONFIG.ttlMinutes * 60);
    expect(await verifyOtp(deps, challengeId, code)).toEqual({ ok: false, reason: "expired" });
  });

  it("acepta el código justo antes de vencer", async () => {
    const { challengeId } = await requestOtp(deps, laura);
    const code = sender.last.code;
    advance(OTP_CONFIG.ttlMinutes * 60 - 1);
    expect((await verifyOtp(deps, challengeId, code)).ok).toBe(true);
  });

  it("solo vale el último código pedido", async () => {
    const first = await requestOtp(deps, laura);
    const firstCode = sender.last.code;
    advance(OTP_CONFIG.resendCooldownSeconds);
    const second = await requestOtp(deps, laura);
    expect(await verifyOtp(deps, first.challengeId, firstCode)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect((await verifyOtp(deps, second.challengeId, sender.last.code)).ok).toBe(true);
  });

  it("rechaza ids que no son de un reto", async () => {
    expect(await verifyOtp(deps, "no-es-uuid", "123456")).toEqual({ ok: false, reason: "invalid" });
    expect(await verifyOtp(deps, "40000000-0000-4000-8000-000000000009", "123456")).toEqual({
      ok: false,
      reason: "invalid",
    });
  });
});

describe("resendOtp", () => {
  it("reenvía por SMS a la misma unidad y anula el código anterior", async () => {
    const first = await requestOtp(deps, laura);
    const firstCode = sender.last.code;
    advance(OTP_CONFIG.resendCooldownSeconds);
    const r = await resendOtp(deps, first.challengeId, "sms");
    expect(r.status).toBe("sent");
    expect(sender.last).toMatchObject({ channel: "sms", to: "+573001234567" });
    expect((await verifyOtp(deps, first.challengeId, firstCode)).ok).toBe(false);
    expect(await verifyOtp(deps, r.challengeId, sender.last.code)).toMatchObject({
      ok: true,
      unitId: U1,
    });
  });

  it("respeta la espera entre envíos", async () => {
    const first = await requestOtp(deps, laura);
    const r = await resendOtp(deps, first.challengeId, "sms");
    expect(r.status).toBe("rate_limited");
    expect(sender.sent).toHaveLength(1);
  });

  it("no hace nada con un reto inexistente o ya usado", async () => {
    expect((await resendOtp(deps, "basura", "sms")).status).toBe("not_found");
    const first = await requestOtp(deps, laura);
    await verifyOtp(deps, first.challengeId, sender.last.code);
    advance(OTP_CONFIG.resendCooldownSeconds);
    expect((await resendOtp(deps, first.challengeId, "sms")).status).toBe("not_found");
  });
});

describe("recordResidentLogin", () => {
  const input = () => ({
    conjuntoId: C1,
    residentId: R1,
    unitId: U1,
    authUserId: AUTH_USER,
    now: clock,
  });

  it("vincula el usuario, registra la autorización de datos y audita", async () => {
    await recordResidentLogin(db, input());
    const r = await pg.query<{
      auth_user_id: string;
      data_consent_at: Date | null;
      data_consent_version: string | null;
    }>(`select auth_user_id, data_consent_at, data_consent_version from residents where id = $1`, [
      R1,
    ]);
    expect(r.rows[0]).toMatchObject({ auth_user_id: AUTH_USER, data_consent_version: "ingreso-v1" });
    expect(r.rows[0]?.data_consent_at?.getTime()).toBe(clock.getTime());

    const audit = await pg.query<{ action: string; actor_user_id: string }>(
      `select action, actor_user_id from audit_log order by action`,
    );
    expect(audit.rows.map((a) => a.action)).toEqual(["auth.login", "resident.updated"]);
    expect(audit.rows.every((a) => a.actor_user_id === AUTH_USER)).toBe(true);
  });

  it("en ingresos siguientes no reescribe la autorización", async () => {
    await recordResidentLogin(db, input());
    const firstConsent = clock.getTime();
    advance(3600);
    await recordResidentLogin(db, { ...input(), now: clock });
    const r = await pg.query<{ data_consent_at: Date }>(
      `select data_consent_at from residents where id = $1`,
      [R1],
    );
    expect(r.rows[0]?.data_consent_at.getTime()).toBe(firstConsent);
    expect(await countRows(`audit_log where action = 'resident.updated'`)).toBe(1);
    expect(await countRows(`audit_log where action = 'auth.login'`)).toBe(2);
  });

  it("no acepta una unidad que no es del residente", async () => {
    await expect(recordResidentLogin(db, { ...input(), unitId: U3 })).rejects.toThrow(
      /ya no está asociado/,
    );
  });

  it("no acepta un residente de otro conjunto", async () => {
    await expect(recordResidentLogin(db, { ...input(), conjuntoId: C2 })).rejects.toThrow(
      /no existe/,
    );
  });
});
