import { describe, expect, it, vi } from "vitest";

import { ibcRateSchema } from "@/lib/validation/billing";
import { ACTOR, panelSession, sharedPanelDb } from "@/test/panel";

import { listIbcMonths, recordIbcRate } from "./billing-settings";
import { countOpenIbcAlerts, listIbcNotices, missingCurrentIbc, reviewIbcNotice } from "./ibc-notices";
import { type FetchFn, IBC_DATASET_URL, IbcSourceError, parseIbcResponse, syncIbcRates } from "./ibc-sync";
import { ForbiddenError } from "./session";

const panelDb = sharedPanelDb();

/** 24/12/2026, 8:00 de Bogotá (13:00 UTC): la hora del cron. */
const NOW = new Date("2026-12-24T13:00:00Z");
const TODAY = "2026-12-24";

/** Registro con el formato real de datos.gov.co (pare-7x5i), comprobado contra la API. */
const record = (month: string, last: string, pct: string, resolution: string, over: Record<string, string> = {}) => ({
  resolucion: resolution,
  fecha_resolucion: "2026-11-30T00:00:00.000",
  vigencia_desde: `${month}T00:00:00.000`,
  vigencia_hasta: `${last}T00:00:00.000`,
  interes_bancario_corriente: pct,
  modalidad: "CONSUMO Y ORDINARIO",
  ...over,
});
const OCT = record("2026-10-01", "2026-10-31", "19.06%", "1472");
const NOV = record("2026-11-01", "2026-11-30", "18.89%", "1707");
const DEC = record("2026-12-01", "2026-12-31", "19.51%", "1908");
const JAN = record("2027-01-01", "2027-01-31", "19.70%", "2101");

/** `fetch` falso: responde `body` (o lo que diga `respond`), sin red. */
function fakeFetch(body: unknown, respond?: () => Response | Promise<Response>) {
  return vi.fn<FetchFn>(async () => (respond ? respond() : Response.json(body)));
}

const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

type Db = Awaited<ReturnType<typeof panelDb.fresh>>;

async function state({ sql }: Db) {
  const rates = await sql.query<{ month: string; rate: string; source: string; resolution: string | null; by: string | null }>(
    `select date_format(month, '%Y-%m') as month, cast(rate_pct as char) as rate, cast(source as char) as source,
       resolution, recorded_by as \`by\` from ibc_rates order by month`,
  );
  const notices = await sql.query<{ kind: string; month: string; official: string; recorded: string | null }>(
    `select cast(kind as char) as kind, date_format(month, '%Y-%m') as month, cast(official_pct as char) as official,
       cast(recorded_pct as char) as recorded from ibc_notices order by month, kind`,
  );
  const audits = await sql.query<{ action: string; actor_type: string; entity_id: string; after: unknown }>(
    `select action, cast(actor_type as char) as actor_type, entity_id, \`after\` from audit_log order by created_at, entity_id`,
  );
  return {
    rates: rates.rows,
    notices: notices.rows,
    audits: audits.rows.map((a) => ({ ...a, after: typeof a.after === "string" ? (JSON.parse(a.after) as unknown) : a.after })),
  };
}

describe("parseIbcResponse: formato de datos.gov.co validado con Zod", () => {
  it("respuesta válida: un IBC por mes, con resolución y vigencia del mes completo", () => {
    const months = parseIbcResponse([NOV, DEC, { ...DEC }]);
    expect([...months.values()]).toEqual([
      { month: "2026-11-01", ratePct: "18.89", resolution: "1707", validFrom: "2026-11-01", validTo: "2026-11-30" },
      { month: "2026-12-01", ratePct: "19.51", resolution: "1908", validFrom: "2026-12-01", validTo: "2026-12-31" },
    ]);
    // Febrero de un año bisiesto y porcentaje sin decimales.
    expect(parseIbcResponse([record("2028-02-01", "2028-02-29", "20%", "300")]).get("2028-02-01")?.ratePct).toBe("20");
    expect(parseIbcResponse([])).toEqual(new Map());
  });

  it.each([
    ["no es una lista", { error: true }],
    ["falta un campo", [{ ...DEC, interes_bancario_corriente: undefined }]],
    ["porcentaje inválido", [record("2026-12-01", "2026-12-31", "abc%", "1908")]],
    ["porcentaje sin %", [record("2026-12-01", "2026-12-31", "19.51", "1908")]],
    ["porcentaje en cero", [record("2026-12-01", "2026-12-31", "0%", "1908")]],
    ["porcentaje mayor que 100", [record("2026-12-01", "2026-12-31", "100.01%", "1908")]],
    ["otra modalidad", [record("2026-12-01", "2026-12-31", "48.79%", "1908", { modalidad: "CONSUMO BAJO MONTO" })]],
    ["fecha inexistente", [record("2026-02-01", "2026-02-30", "19%", "1")]],
    ["vigencia que no cubre el mes completo", [record("2026-12-01", "2026-12-30", "19.51%", "1908")]],
    ["vigencia que empieza a mitad de mes", [record("2026-12-02", "2026-12-31", "19.51%", "1908")]],
    ["vigencia trimestral", [record("2026-10-01", "2026-12-31", "19.51%", "1908")]],
    ["duplicados contradictorios", [DEC, record("2026-12-01", "2026-12-31", "19.52%", "1909")]],
  ])("rechaza la respuesta completa: %s", (_case, body) => {
    expect(() => parseIbcResponse(body)).toThrow(IbcSourceError);
  });
});

describe("syncIbcRates", () => {
  it("pide solo consumo y ordinario desde el primer mes registrado", async () => {
    const db = await panelDb.fresh();
    await recordIbcRate(db.db, panelSession("admin"), ibcRateSchema.parse({ month: "2026-10", ratePct: "19.06" }), TODAY);
    const fetchFn = fakeFetch([]);
    await syncIbcRates(db.db, { fetchFn, now: NOW });
    const url = new URL(String(fetchFn.mock.calls[0]?.[0]));
    expect(`${url.origin}${url.pathname}`).toBe(IBC_DATASET_URL);
    expect(url.searchParams.get("$where")).toBe("modalidad = 'CONSUMO Y ORDINARIO' AND vigencia_desde >= '2026-10-01T00:00:00'");
  });

  it("sin registros previos guarda el IBC del mes en curso: diciembre de 2026 = 19,51 % (tasa 29,27 %), del sistema", async () => {
    const db = await panelDb.fresh();
    expect(await missingCurrentIbc(db.db, TODAY)).toBe("2026-12-01");
    // Noviembre es anterior al primer mes registrado (no hay ninguno): no se trae.
    const result = await syncIbcRates(db.db, { fetchFn: fakeFetch([NOV, DEC]), now: NOW });
    expect(result).toEqual({ status: "ok", recorded: ["2026-12-01"], mismatched: [], unchanged: [] });

    const { rates, notices, audits } = await state(db);
    expect(rates).toEqual([{ month: "2026-12", rate: "19.5100", source: "automatic", resolution: "1908", by: null }]);
    expect(notices).toEqual([{ kind: "recorded", month: "2026-12", official: "19.5100", recorded: null }]);
    expect(audits).toEqual([
      {
        action: "ibc_rate.recorded",
        actor_type: "system",
        entity_id: "2026-12-01",
        after: {
          ratePct: "19.51",
          source: "automatic",
          lateRatePct: "29.27",
          resolution: "1908",
          validFrom: "2026-12-01",
          validTo: "2026-12-31",
          fetchedAt: NOW.toISOString(),
        },
      },
    ]);
    // El aviso lleva mes, IBC, tasa resultante y resolución; la alerta de mes sin IBC desaparece.
    expect(await listIbcNotices(db.db)).toEqual([
      expect.objectContaining({ kind: "recorded", month: "2026-12-01", officialPct: "19.51", officialLateRatePct: "29.27", resolution: "1908" }),
    ]);
    expect(await missingCurrentIbc(db.db, TODAY)).toBeNull();
    // El historial muestra el origen y la tasa resultante.
    const [dec] = (await listIbcMonths(db.db, TODAY)).filter((m) => m.month === "2026-12-01");
    expect(dec).toMatchObject({ ratePct: "19.51", lateRatePct: "29.27", source: "automatic", resolution: "1908" });
  });

  it("completa los meses que faltan desde el primero registrado y el siguiente si ya está publicado", async () => {
    const db = await panelDb.fresh();
    await recordIbcRate(db.db, panelSession("admin"), ibcRateSchema.parse({ month: "2026-10", ratePct: "19.06" }), TODAY);
    const result = await syncIbcRates(db.db, { fetchFn: fakeFetch([OCT, NOV, DEC, JAN]), now: NOW });
    expect(result).toEqual({
      status: "ok",
      recorded: ["2026-11-01", "2026-12-01", "2027-01-01"],
      mismatched: [],
      unchanged: ["2026-10-01"],
    });
    expect((await state(db)).rates.map((r) => [r.month, r.rate, r.source])).toEqual([
      ["2026-10", "19.0600", "manual"],
      ["2026-11", "18.8900", "automatic"],
      ["2026-12", "19.5100", "automatic"],
      ["2027-01", "19.7000", "automatic"],
    ]);
    // Un aviso por cada mes guardado.
    expect((await state(db)).notices.map((n) => `${n.kind}:${n.month}`)).toEqual([
      "recorded:2026-11",
      "recorded:2026-12",
      "recorded:2027-01",
    ]);
  });

  it("doble ejecución (seguida o simultánea): sin duplicados de tasas, avisos ni bitácora", async () => {
    const db = await panelDb.fresh();
    const fetchFn = fakeFetch([DEC, JAN]);
    await syncIbcRates(db.db, { fetchFn, now: NOW });
    const once = await state(db);
    expect(await syncIbcRates(db.db, { fetchFn, now: NOW })).toEqual({
      status: "ok",
      recorded: [],
      mismatched: [],
      unchanged: ["2026-12-01", "2027-01-01"],
    });
    expect(await state(db)).toEqual(once);

    const other = await panelDb.fresh();
    const results = await Promise.all([1, 2, 3].map(() => syncIbcRates(other.db, { fetchFn, now: NOW })));
    expect(results.flatMap((r) => (r.status === "ok" ? r.recorded : []))).toEqual(["2026-12-01", "2027-01-01"]);
    const parallel = await state(other);
    expect(parallel.rates).toHaveLength(2);
    expect(parallel.notices).toHaveLength(2);
    expect(parallel.audits).toHaveLength(2);
  });

  it("nunca sobrescribe un valor manual: avisa una sola vez con los dos valores", async () => {
    const db = await panelDb.fresh();
    await recordIbcRate(db.db, panelSession("admin"), ibcRateSchema.parse({ month: "2026-12", ratePct: "19" }), TODAY);
    const before = (await state(db)).audits;
    const fetchFn = fakeFetch([DEC]);
    expect(await syncIbcRates(db.db, { fetchFn, now: NOW })).toEqual({
      status: "ok",
      recorded: [],
      mismatched: ["2026-12-01"],
      unchanged: [],
    });
    await syncIbcRates(db.db, { fetchFn, now: NOW });
    const { rates, notices, audits } = await state(db);
    expect(rates).toEqual([{ month: "2026-12", rate: "19.0000", source: "manual", resolution: null, by: ACTOR }]);
    expect(notices).toEqual([{ kind: "mismatch", month: "2026-12", official: "19.5100", recorded: "19.0000" }]);
    expect(audits).toEqual(before);
    expect(await listIbcNotices(db.db)).toEqual([
      expect.objectContaining({
        kind: "mismatch",
        officialPct: "19.51",
        officialLateRatePct: "29.27",
        recordedPct: "19",
        recordedLateRatePct: "28.5",
      }),
    ]);
  });

  it.each([
    ["caída de la red", () => Promise.reject(new TypeError("fetch failed"))],
    ["error del servidor", () => new Response("Service Unavailable", { status: 503 })],
    ["cuerpo que no es JSON", () => new Response("<html>", { status: 200 })],
    ["respuesta inválida", () => Response.json([DEC, record("2026-11-01", "2026-11-15", "18.89%", "1707")])],
    ["duplicados contradictorios", () => Response.json([DEC, { ...DEC, interes_bancario_corriente: "20.00%" }])],
  ])("%s: no guarda nada y registra el error", async (_case, respond) => {
    const log = quiet();
    const db = await panelDb.fresh();
    const result = await syncIbcRates(db.db, { fetchFn: fakeFetch(null, respond), now: NOW });
    expect(result).toMatchObject({ status: "error" });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("[ibc] sincronización fallida"));
    expect(await state(db)).toEqual({ rates: [], notices: [], audits: [] });
    // Sigue la alerta de mes sin IBC.
    expect(await missingCurrentIbc(db.db, TODAY)).toBe("2026-12-01");
  });
});

describe("alertas y avisos del IBC", () => {
  it("cuenta los avisos sin revisar y el mes sin IBC; revisar deja bitácora sin proyecto", async () => {
    const db = await panelDb.fresh();
    expect(await countOpenIbcAlerts(db.db, TODAY)).toBe(1);
    await syncIbcRates(db.db, { fetchFn: fakeFetch([DEC]), now: NOW });
    expect(await countOpenIbcAlerts(db.db, TODAY)).toBe(1);
    const [notice] = await listIbcNotices(db.db);
    if (!notice) throw new Error("Falta el aviso.");

    await expect(reviewIbcNotice(db.db, panelSession("consejo"), { noticeId: notice.id })).rejects.toThrow(ForbiddenError);
    await reviewIbcNotice(db.db, panelSession("admin"), { noticeId: notice.id });
    await expect(reviewIbcNotice(db.db, panelSession("admin"), { noticeId: notice.id })).rejects.toThrow(/ya estaba revisado/);
    expect(await countOpenIbcAlerts(db.db, TODAY)).toBe(0);
    expect((await db.audit()).at(-1)).toMatchObject({
      project_id: null,
      action: "ibc_notice.reviewed",
      entity_id: "2026-12-01",
      actor_user_id: ACTOR,
    });
  });

  it("el registro manual sigue disponible y hace desaparecer la alerta del mes", async () => {
    const db = await panelDb.fresh();
    await recordIbcRate(db.db, panelSession("admin"), ibcRateSchema.parse({ month: "2026-12", ratePct: "19.51" }), TODAY);
    expect(await missingCurrentIbc(db.db, TODAY)).toBeNull();
    const [dec] = (await listIbcMonths(db.db, TODAY)).filter((m) => m.month === "2026-12-01");
    expect(dec).toMatchObject({ ratePct: "19.51", lateRatePct: "29.27", source: "manual", resolution: null });
  });
});
