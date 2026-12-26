import { expect, type Page, test } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import readXlsxFile from "read-excel-file/node";

import { todayInBogota } from "../src/lib/dates";
import { formatCOP } from "../src/lib/money";
import { allocatePayment } from "../src/server/payments/allocation";
import { BALANCE_UNAVAILABLE, balanceTotal, lotBalance } from "../src/server/payments/balance";
import { brand } from "../src/config/brand";
import { BACKEND_URL, E2E_ENV } from "./support/env";

/**
 * Pago desde el portal con Wompi simulado: el Web Checkout (checkout.wompi.co)
 * se intercepta en el navegador y la API de transacciones la responde el
 * backend local. Nunca se llama al Wompi real.
 */

const CEDULA = "1020304050";
const TODAY = todayInBogota();

/** Primer día del mes, `back` meses antes del actual. */
function monthStart(back: number): string {
  const [y, m] = TODAY.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 - back, 1));
  return d.toISOString().slice(0, 10);
}

/** Año siguiente al actual (Bogotá): «Desde» ofrece los meses libres de los próximos 24 meses. */
const NEXT_YEAR = String(Number(TODAY.slice(0, 4)) + 1);

/** Despliega los lotes del grupo de la tabla de cuotas cuyo mes es `month` («Enero de 2027»). */
async function openGroup(page: Page, month: string) {
  await page.getByRole("button", { name: `Ver los lotes de ${month}` }).filter({ visible: true }).first().click();
}

// Tres cuotas ordinarias (hace dos meses, el mes pasado y este) y una extraordinaria.
const FEES = [
  { period: monthStart(0), amount: 348_000 },
  { period: monthStart(2), amount: 335_000 },
  { period: monthStart(1), amount: 348_000 },
  { period: monthStart(1), amount: 120_000, kind: "extraordinary" as const },
];
const IBC = Object.fromEntries([0, 1, 2].map((b) => [monthStart(b), "17.5"]));
const SETTINGS = { minPartialPayment: 50_000, ibc: IBC };

/** Lo que debería mostrar y cobrar el servidor, con las mismas funciones puras. */
function expectedBalance() {
  const terms = {
    dueDay: 1,
    graceDay: 5,
    ibcByMonth: new Map(Object.entries(IBC).map(([m, r]) => [m.slice(0, 7), r])),
  };
  const ledger = FEES.map((f, i) => ({
    id: `f${i}`,
    period: f.period,
    kind: f.kind ?? ("ordinary" as const),
    amount: f.amount,
    adjustments: 0,
    payments: [],
  }));
  const fees = lotBalance(ledger, TODAY, terms);
  return { fees, ...balanceTotal(fees) };
}

type Seed = { fees?: typeof FEES | { period: string; amount: number }[] } & Partial<typeof SETTINGS>;

async function loginResident(page: Page, seed: Seed = {}): Promise<string> {
  const project = `Proyecto ${randomUUID()}`;
  const seeded = await page.request.post(`${BACKEND_URL}/seed`, { data: { project, cedula: CEDULA, ...seed } });
  expect(seeded.ok()).toBe(true);
  await enterPortal(page, project);
  return project;
}

/** El residente de la manzana 4, lote 12, entra al portal de un proyecto ya sembrado. */
async function enterPortal(page: Page, project: string): Promise<void> {
  await page.context().clearCookies();
  await page.goto("/");
  await page.getByRole("combobox", { name: "Proyecto" }).click();
  await page.getByPlaceholder("Buscar proyecto…").fill(project);
  await page.getByRole("option", { name: project }).click();
  await page.getByLabel("Manzana").fill("4");
  await page.getByLabel("Lote").fill("12");
  await page.getByLabel("Número de cédula").fill(CEDULA);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/portal$/);
}

const inspect = async (page: Page, project: string) =>
  (await page.request.get(`${BACKEND_URL}/inspect/payments?project=${encodeURIComponent(project)}`)).json();

/**
 * Simula el checkout: guarda lo que recibió, registra la transacción en el
 * Wompi falso con el estado dado y devuelve al residente a `redirect-url?id=`.
 */
async function fakeCheckout(page: Page, status: "APPROVED" | "DECLINED" | "PENDING") {
  const received: (Record<string, string> & { transactionId?: string })[] = [];
  await page.route("https://checkout.wompi.co/p/**", async (route) => {
    const params = Object.fromEntries(new URL(route.request().url()).searchParams);
    const id = `${Date.now()}-${Math.floor(Math.random() * 1e5)}`;
    received.push(params);
    transactionIds.set(params.reference ?? "", id);
    await page.request.post(`${BACKEND_URL}/wompi/transactions`, {
      data: { id, reference: params.reference, amount_in_cents: Number(params["amount-in-cents"]), status },
    });
    await route.fulfill({ status: 302, headers: { location: `${params["redirect-url"]}?id=${id}` } });
  });
  return received;
}

/** Id de la transacción simulada por referencia, para mandar el evento del webhook. */
const transactionIds = new Map<string, string>();

/** Evento `transaction.updated` firmado con el secreto de eventos de prueba, como lo documenta Wompi. */
function webhookBody(tx: { id: string; status: string; amountInCents: number; reference: string }, secret = E2E_ENV.WOMPI_EVENTS_SECRET) {
  const timestamp = Math.floor(Date.now() / 1000);
  const checksum = createHash("sha256").update(`${tx.id}${tx.status}${tx.amountInCents}${timestamp}${secret}`).digest("hex");
  return JSON.stringify({
    event: "transaction.updated",
    data: { transaction: { id: tx.id, status: tx.status, amount_in_cents: tx.amountInCents, reference: tx.reference } },
    environment: "test",
    signature: { properties: ["transaction.id", "transaction.status", "transaction.amount_in_cents"], checksum },
    timestamp,
  });
}

async function sendWebhook(page: Page, reference: string, amount: number, secret?: string) {
  const body = webhookBody({ id: transactionIds.get(reference) ?? "", status: "APPROVED", amountInCents: amount * 100, reference }, secret);
  const response = await page.request.post("/api/webhooks/wompi", { data: body, headers: { "content-type": "application/json" } });
  return response.status();
}

const balanceRows = (page: Page) => page.getByRole("list", { name: "Cuotas pendientes" }).getByRole("listitem");

/** Rótulo e importe exacto de una cuota del saldo (van en elementos separados, sin espacio entre ellos). */
const amountLine = (label: string, amount: number) =>
  new RegExp(`${label}\\s*${formatCOP(amount).replace(/[$.]/g, "\\$&")}(?![\\d.])`);

test("el saldo muestra capital e intereses por cuota y el residente paga el total", async ({ page }) => {
  const project = await loginResident(page, { fees: FEES, ...SETTINGS });
  const expected = expectedBalance();
  expect(expected.interest).toBeGreaterThan(0);

  // Inicio: total con capital e intereses al día de hoy.
  await expect(page.getByTestId("home-balance")).toHaveText(formatCOP(expected.total));

  const received = await fakeCheckout(page, "APPROVED");
  await page.goto("/portal/pagar");
  await expect(balanceRows(page)).toHaveCount(4);
  for (const [i, fee] of expected.fees.entries()) {
    const row = balanceRows(page).nth(i);
    await expect(row).toContainText(fee.kind === "ordinary" ? "Cuota ordinaria" : "Cuota extraordinaria");
    await expect(row).toContainText(amountLine("Capital", fee.capital));
    await expect(row).toContainText(amountLine("Mora al día de hoy", fee.interest));
  }
  await expect(page.getByTestId("balance-capital")).toHaveText(formatCOP(expected.capital));
  await expect(page.getByTestId("balance-interest")).toHaveText(formatCOP(expected.interest));
  await expect(page.getByTestId("balance-total")).toHaveText(formatCOP(expected.total));

  // Resumen antes de pagar: lo que cubre el total, cuota por cuota.
  const summary = page.getByRole("list", { name: "Cuotas que cubre tu pago" }).getByRole("listitem");
  await expect(summary).toHaveCount(4);
  for (const [i, fee] of expected.fees.entries()) {
    await expect(summary.nth(i)).toContainText(`Intereses ${formatCOP(fee.interest)} · Capital ${formatCOP(fee.capital)}`);
  }
  await expect(page.getByTestId("summary-total")).toHaveText(formatCOP(expected.total));

  await page.getByRole("button", { name: "Pagar con Wompi" }).click();
  await expect(page).toHaveURL(/\/portal\/pagos\/resultado\?id=/);
  await expect(page.getByRole("heading", { name: "Pago aprobado" })).toBeVisible();

  // Lo que recibió Wompi: el total calculado por el servidor, en centavos, y firmado.
  const cents = String(expected.total * 100);
  const sent = received[0] ?? {};
  const reference = sent.reference ?? "";
  const expiration = sent["expiration-time"] ?? "";
  // Vence en 30 minutos (ISO 8601 UTC, como pide Wompi).
  expect(expiration).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000Z$/);
  const minutesLeft = (Date.parse(expiration) - Date.now()) / 60_000;
  expect(minutesLeft).toBeGreaterThan(28);
  expect(minutesLeft).toBeLessThanOrEqual(30);
  expect(sent).toEqual({
    "public-key": E2E_ENV.NEXT_PUBLIC_WOMPI_PUBLIC_KEY,
    currency: "COP",
    "amount-in-cents": cents,
    reference,
    "signature:integrity": createHash("sha256")
      .update(`${reference}${cents}COP${expiration}${E2E_ENV.WOMPI_INTEGRITY_SECRET}`)
      .digest("hex"),
    "redirect-url": `${E2E_ENV.APP_URL}/portal/pagos/resultado`,
    "expiration-time": expiration,
  });

  // Imputación prevista guardada en el intento; el pago no se registra aquí.
  expect(await inspect(page, project)).toEqual({
    intents: [{ reference, amount: expected.total, status: "pending" }],
    planned: expected.fees.map((f) => ({ period: f.period, interest: f.interest, capital: f.capital })),
    payments: 0,
    credits: [],
    receipts: [],
  });
  await page.goto("/portal/pagar");
  await expect(page.getByTestId("balance-total")).toHaveText(formatCOP(expected.total));
});

test("abono parcial: valida el mínimo y se imputa primero a intereses de la más antigua", async ({ page }) => {
  const project = await loginResident(page, { fees: FEES, ...SETTINGS });
  await fakeCheckout(page, "PENDING");
  await page.goto("/portal/pagar");

  await page.getByLabel(/Abonar otro valor/).check();
  await page.getByLabel("Valor del abono").fill("40.000");
  await page.getByRole("button", { name: "Pagar con Wompi" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "abono" })).toHaveText("El abono mínimo es de $50.000.");

  const { lines } = allocatePayment(400_000, expectedBalance().fees);
  const covered = lines.filter((l) => l.interestPaid + l.capitalPaid > 0);
  const planned = covered.map((l) => ({ period: l.period, interest: l.interestPaid, capital: l.capitalPaid }));

  await page.getByLabel("Valor del abono").fill("400.000");
  // El resumen muestra solo las cuotas que alcanza a cubrir el abono.
  const summary = page.getByRole("list", { name: "Cuotas que cubre tu pago" }).getByRole("listitem");
  await expect(summary).toHaveCount(covered.length);
  for (const [i, l] of covered.entries()) {
    await expect(summary.nth(i)).toContainText(`Intereses ${formatCOP(l.interestPaid)} · Capital ${formatCOP(l.capitalPaid)}`);
  }
  await expect(page.getByTestId("summary-total")).toHaveText("$400.000");
  await page.getByRole("button", { name: "Pagar con Wompi" }).click();
  await expect(page.getByRole("heading", { name: "Pago pendiente" })).toBeVisible();

  const state = await inspect(page, project);
  expect(state.intents).toEqual([expect.objectContaining({ amount: 400_000, status: "pending" })]);
  expect(state.planned).toEqual(planned);
  // Primero toda la mora de todas las cuotas; el excedente va al capital de la más antigua.
  expect(lines.every((l) => l.interestRemaining === 0)).toBe(true);
  expect(planned[0]?.capital).toBeGreaterThan(0);
});

for (const [status, heading, text] of [
  ["DECLINED", "Pago rechazado", "Puedes intentarlo de nuevo"],
  ["PENDING", "Pago pendiente", "Se confirmará en unos minutos"],
] as const) {
  test(`muestra el pago ${heading.split(" ")[1]} al volver de Wompi`, async ({ page }) => {
    await loginResident(page, { fees: FEES, ...SETTINGS });
    await fakeCheckout(page, status);
    await page.goto("/portal/pagar");
    await page.getByRole("button", { name: "Pagar con Wompi" }).click();
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    await expect(page.getByText(text)).toBeVisible();
    if (status === "DECLINED") {
      await page.getByRole("link", { name: "Intentar de nuevo" }).click();
      await expect(page).toHaveURL(/\/portal\/pagar$/);
    }
  });
}

test("el webhook confirma el pago aprobado: el saldo queda al día y el evento repetido no hace nada", async ({ page }) => {
  const project = await loginResident(page, { fees: FEES, ...SETTINGS });
  const expected = expectedBalance();
  const received = await fakeCheckout(page, "APPROVED");
  await page.goto("/portal/pagar");
  await page.getByRole("button", { name: "Pagar con Wompi" }).click();
  await expect(page.getByRole("heading", { name: "Pago aprobado" })).toBeVisible();
  const reference = received[0]?.reference ?? "";

  // Firma inválida: 401 y nada cambia.
  expect(await sendWebhook(page, reference, expected.total, "test_events_otro")).toBe(401);
  expect((await inspect(page, project)).payments).toBe(0);

  expect(await sendWebhook(page, reference, expected.total)).toBe(200);
  expect(await sendWebhook(page, reference, expected.total)).toBe(200);
  expect(await inspect(page, project)).toMatchObject({
    intents: [{ reference, amount: expected.total, status: "approved" }],
    payments: 1,
    credits: [],
    receipts: [1],
  });

  await page.goto("/portal/pagar");
  await expect(page.getByText("Estás al día")).toBeVisible();
  await page.goto("/portal");
  await expect(page.getByTestId("home-balance")).toHaveText("$0");
});

test("un pago que supera el saldo deja saldo a favor, visible en el portal y como alerta en el panel", async ({ page }) => {
  const project = await loginResident(page, { fees: FEES, ...SETTINGS });
  const expected = expectedBalance();
  const received = await fakeCheckout(page, "APPROVED");
  // Abona 400.000 y, sin esperar la confirmación, paga también el total.
  await page.goto("/portal/pagar");
  await page.getByLabel(/Abonar otro valor/).check();
  await page.getByLabel("Valor del abono").fill("400.000");
  await page.getByRole("button", { name: "Pagar con Wompi" }).click();
  await expect(page.getByRole("heading", { name: "Pago aprobado" })).toBeVisible();
  await page.goto("/portal/pagar");
  await page.getByRole("button", { name: "Pagar con Wompi" }).click();
  await expect(page.getByRole("heading", { name: "Pago aprobado" })).toBeVisible();
  const [partial, total] = [received[0]?.reference ?? "", received[1]?.reference ?? ""];

  expect(await sendWebhook(page, partial, 400_000)).toBe(200);
  expect(await sendWebhook(page, total, expected.total)).toBe(200);
  expect(await inspect(page, project)).toMatchObject({ payments: 2, credits: [400_000], receipts: [1, 2] });

  await page.goto("/portal/pagar");
  await expect(page.getByTestId("credit")).toContainText("$400.000");
  await page.goto("/portal");
  await expect(page.getByTestId("home-credit")).toHaveText("Saldo a favor: $400.000");

  // La administración ve la alerta y la marca como revisada.
  const email = `${randomUUID()}@demo.test`;
  await page.request.post(`${BACKEND_URL}/seed`, { data: { role: "admin", joinProject: project, email, password: "clave-de-prueba" } });
  await page.goto("/admin/ingresar");
  await page.getByLabel("Correo").fill(email);
  await page.getByLabel("Contraseña").fill("clave-de-prueba");
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/admin$/);
  const desktop = test.info().project.name === "escritorio";
  if (desktop) await expect(page.getByTestId("nav-badge")).toHaveText("1");
  await page.goto("/admin/alertas");
  const alert = page.getByRole("list", { name: "Alertas de pagos" }).getByRole("listitem");
  await expect(alert).toHaveCount(1);
  await expect(alert).toContainText("Saldo a favor");
  await expect(alert).toContainText("Excedente de $400.000");
  await alert.getByRole("button", { name: "Marcar como revisada" }).click();
  await expect(alert).toContainText("Revisada");
  if (desktop) await expect(page.getByTestId("nav-badge")).toHaveCount(0);
});

test("si vuelve a pagar sin haber terminado en Wompi, se reutiliza el mismo intento", async ({ page }) => {
  const project = await loginResident(page, { fees: FEES, ...SETTINGS });
  // El residente abre el checkout y lo abandona: Wompi no lo devuelve.
  const references: string[] = [];
  await page.route("https://checkout.wompi.co/p/**", async (route) => {
    references.push(new URL(route.request().url()).searchParams.get("reference") ?? "");
    await route.fulfill({ status: 200, contentType: "text/html", body: "<h1>Wompi</h1>" });
  });
  for (let i = 0; i < 2; i++) {
    await page.goto("/portal/pagar");
    await page.getByRole("button", { name: "Pagar con Wompi" }).click();
    await expect(page.getByRole("heading", { name: "Wompi" })).toBeVisible();
  }
  expect(references).toHaveLength(2);
  expect(references[1]).toBe(references[0]);
  const state = await inspect(page, project);
  expect(state.intents).toHaveLength(1);
});

test("sin abono mínimo configurado, solo se puede pagar el total", async ({ page }) => {
  await loginResident(page, { fees: FEES, ...SETTINGS, minPartialPayment: undefined });
  await page.goto("/portal/pagar");
  await expect(page.getByText(/Pagar el total/)).toBeVisible();
  await expect(page.getByText("Abonar otro valor")).toHaveCount(0);
});

test("si falta el IBC de un mes, no se supone: el portal no deja pagar", async ({ page }) => {
  // 2020 no tiene IBC registrado.
  await loginResident(page, { fees: [{ period: "2020-01-01", amount: 300_000 }] });
  await page.goto("/portal/pagar");
  await expect(page.getByText(BALANCE_UNAVAILABLE)).toBeVisible();
  await expect(page.getByRole("button", { name: /^Pagar/ })).toHaveCount(0);
  await page.goto("/portal");
  await expect(page.getByText(BALANCE_UNAVAILABLE)).toBeVisible();
});

test("una transacción ajena o inexistente no muestra estado", async ({ page }) => {
  await loginResident(page, { fees: FEES, ...SETTINGS });
  await page.goto("/portal/pagos/resultado?id=999-1-1");
  await expect(page.getByRole("heading", { name: "No pudimos confirmar el pago" })).toBeVisible();
});

test("sin cuotas pendientes, el residente está al día", async ({ page }) => {
  await loginResident(page);
  await page.goto("/portal/pagar");
  await expect(page.getByText("Estás al día")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Pagar/ })).toHaveCount(0);
});

test("el portal muestra las secciones próximas bloqueadas, sin enlace", async ({ page }) => {
  await loginResident(page, { fees: FEES, ...SETTINGS });
  await page.goto("/portal/secciones");
  const pqr = page.getByRole("main").getByRole("listitem").filter({ hasText: "PQR" });
  await expect(pqr).toContainText("Próximamente");
  await expect(pqr.getByRole("link")).toHaveCount(0);
  await expect(pqr).not.toContainText("solo en local");
  // Circulares tiene código pero sigue bloqueada: sin enlace, sin aviso en el inicio, con las rutas y el PDF cerrados.
  const circulars = page.getByRole("main").getByRole("listitem").filter({ has: page.getByText("Circulares", { exact: true }) });
  await expect(circulars).toContainText("Próximamente");
  await expect(circulars).not.toContainText("solo en local");
  await expect(circulars.getByRole("link")).toHaveCount(0);
  for (const path of ["/portal/circulares", `/portal/circulares/${randomUUID()}`, "/portal/secciones/circulares"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/portal\/secciones\/circulares$/);
    await expect(page.getByRole("main")).toContainText("Próximamente");
  }
  expect((await page.request.get(`/portal/circulares/${randomUUID()}/adjunto`)).status()).toBe(404);
  await page.goto("/portal");
  await expect(page.getByTestId("home-circulars")).toHaveCount(0);
  // «Visitas y paquetes» (Portería) tiene código pero sigue bloqueada: sin enlace, sin aviso de paquetes y con la ruta cerrada.
  await expect(page.getByTestId("home-packages")).toHaveCount(0);
  await page.goto("/portal/secciones");
  const gate = page.getByRole("main").getByRole("listitem").filter({ has: page.getByText("Visitas y paquetes", { exact: true }) });
  await expect(gate).toContainText("Próximamente");
  await expect(gate).not.toContainText("solo en local");
  await expect(gate.getByRole("link")).toHaveCount(0);
  for (const path of ["/portal/porteria", "/portal/secciones/porteria"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/portal\/secciones\/porteria$/);
    await expect(page.getByRole("main")).toContainText("Próximamente");
  }
  await page.goto("/portal/secciones");
  // PQR tiene código pero sigue bloqueada: la ruta directa lleva a «Próximamente» y las fotos dan 404.
  for (const path of ["/portal/pqr", `/portal/pqr/${randomUUID()}`]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/portal\/secciones\/pqr$/);
    await expect(page.getByRole("main")).toContainText("Próximamente");
  }
  expect((await page.request.get(`/portal/pqr/${randomUUID()}/fotos/${randomUUID()}`)).status()).toBe(404);

  // Estado de cuenta ya tiene código, pero sigue bloqueada: la app compilada nunca la abre,
  // aunque la base sea local.
  await page.goto("/portal/secciones");
  const statement = page.getByRole("main").getByRole("listitem").filter({ has: page.getByText("Estado de cuenta", { exact: true }) });
  await expect(statement).toContainText("Próximamente");
  await expect(statement).not.toContainText("solo en local");
  await expect(statement.getByRole("link")).toHaveCount(0);
  await page.goto("/portal/estado-de-cuenta");
  await expect(page).toHaveURL(/\/portal\/secciones\/estado-de-cuenta$/);
  await expect(page.getByRole("main")).toContainText("Próximamente");
  expect((await page.request.get("/portal/estado-de-cuenta/descargar")).status()).toBe(404);

  // Paz y salvo también tiene código y sigue bloqueada.
  await page.goto("/portal/secciones");
  const peace = page.getByRole("main").getByRole("listitem").filter({ has: page.getByText("Paz y salvo", { exact: true }) });
  await expect(peace).toContainText("Próximamente");
  await expect(peace).not.toContainText("solo en local");
  await expect(peace.getByRole("link")).toHaveCount(0);
  await page.goto("/portal/paz-y-salvo");
  await expect(page).toHaveURL(/\/portal\/secciones\/paz-y-salvo$/);
  await expect(page.getByRole("main")).toContainText("Próximamente");
  expect((await page.request.get(`/portal/paz-y-salvo/${randomUUID()}/descargar`)).status()).toBe(404);

  // Reservas también tiene código y sigue bloqueada.
  await page.goto("/portal/secciones");
  const reservations = page.getByRole("main").getByRole("listitem").filter({ has: page.getByText("Reservas", { exact: true }) });
  await expect(reservations).toContainText("Próximamente");
  await expect(reservations).not.toContainText("solo en local");
  await expect(reservations.getByRole("link")).toHaveCount(0);
  await page.goto(`/portal/reservas?zone=${randomUUID()}&day=2026-12-19`);
  await expect(page).toHaveURL(/\/portal\/secciones\/reservas$/);
  await expect(page.getByRole("main")).toContainText("Próximamente");

  await page.goto("/portal/secciones/pagar");
  await expect(page).toHaveURL(/\/portal\/pagar$/);
});

/** Entra al panel con un usuario nuevo del rol dado en el proyecto ya creado. */
async function loginStaff(page: Page, project: string, role: "admin" | "contador" | "consejo") {
  await page.context().clearCookies();
  const email = `${randomUUID()}@demo.test`;
  await page.request.post(`${BACKEND_URL}/seed`, { data: { role, joinProject: project, email, password: "clave-de-prueba" } });
  await page.goto("/admin/ingresar");
  await page.getByLabel("Correo").fill(email);
  await page.getByLabel("Contraseña").fill("clave-de-prueba");
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

test("panel de pagos: datos reales, anulación visible en el portal y el panel, totales, detalle y exportación", async ({ page }) => {
  const project = await loginResident(page, { fees: FEES, ...SETTINGS });
  const expected = expectedBalance();
  const received = await fakeCheckout(page, "APPROVED");
  // Abona 400.000 y luego paga el total: el segundo pago deja saldo a favor.
  await page.goto("/portal/pagar");
  await page.getByLabel(/Abonar otro valor/).check();
  await page.getByLabel("Valor del abono").fill("400.000");
  await page.getByRole("button", { name: "Pagar con Wompi" }).click();
  await expect(page.getByRole("heading", { name: "Pago aprobado" })).toBeVisible();
  await page.goto("/portal/pagar");
  await page.getByRole("button", { name: "Pagar con Wompi" }).click();
  await expect(page.getByRole("heading", { name: "Pago aprobado" })).toBeVisible();
  const [partial, total] = [received[0]?.reference ?? "", received[1]?.reference ?? ""];
  expect(await sendWebhook(page, partial, 400_000)).toBe(200);
  expect(await sendWebhook(page, total, expected.total)).toBe(200);

  // Wompi anula el abono ya aplicado.
  const partialTx = transactionIds.get(partial) ?? "";
  await page.request.post(`${BACKEND_URL}/wompi/transactions`, {
    data: { id: partialTx, reference: partial, amount_in_cents: 40_000_000, status: "VOIDED" },
  });
  const voided = webhookBody({ id: partialTx, status: "VOIDED", amountInCents: 40_000_000, reference: partial });
  expect((await page.request.post("/api/webhooks/wompi", { data: voided, headers: { "content-type": "application/json" } })).status()).toBe(200);

  // Portal: el comprobante anulado aparece como «Anulado» con el motivo.
  await page.goto("/portal/pagos");
  const history = page.getByRole("list", { name: "Historial de pagos" }).getByRole("listitem");
  await expect(history).toHaveCount(2);
  const anulado = history.filter({ hasText: partial });
  await expect(anulado.getByTestId("payment-status")).toHaveText("Anulado");
  await expect(anulado.getByTestId("reversal-reason")).toContainText("Anulación en Wompi");
  await expect(history.filter({ hasText: total }).getByTestId("payment-status")).toHaveText("Aplicado");

  // Panel (admin): datos reales y totales del periodo.
  await loginStaff(page, project, "admin");
  await page.goto("/admin/pagos");
  await expect(page.getByText("Datos de demostración")).toHaveCount(0);
  const totals = page.getByTestId("payment-totals");
  await expect(totals).toContainText(`Recaudado${formatCOP(expected.total)}`);
  await expect(totals).toContainText(`Anulaciones${formatCOP(400_000)}`);
  await expect(totals).toContainText("1 pago anulado");
  await expect(page.getByRole("link", { name: new RegExp(partial) }).filter({ visible: true })).toHaveCount(1);
  await expect(page.getByRole("link", { name: new RegExp(total) }).filter({ visible: true })).toHaveCount(1);

  await page.getByLabel("Filtrar por estado").selectOption("reversed");
  await expect(page).toHaveURL(/status=reversed/);
  await expect(page.getByRole("link", { name: new RegExp(total) }).filter({ visible: true })).toHaveCount(0);
  await page.getByRole("link", { name: new RegExp(partial) }).filter({ visible: true }).click();

  // Detalle: comprobante anulado con enlace al ajuste, imputación y bitácora.
  await expect(page.getByRole("heading", { name: `Pago ${partial}` })).toBeVisible();
  await expect(page.getByTestId("receipt")).toContainText("Anulado");
  await expect(page.getByRole("link", { name: "Ver ajuste de reversión" })).toBeVisible();
  await expect(page.getByRole("table", { name: "Imputación por cuota" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Ajustes enlazados" })).toContainText("Reversión por anulación");
  await expect(page.getByRole("list", { name: "Historial del pago" })).toContainText("Anulado por Wompi y revertido");

  // Contador: exporta el periodo; el archivo trae el anulado y el saldo a favor.
  await loginStaff(page, project, "contador");
  await page.goto("/admin/pagos");
  const href = await page.getByRole("link", { name: "Exportar a Excel" }).getAttribute("href");
  const exported = await page.request.get(href ?? "");
  expect(exported.status()).toBe(200);
  const sheets = await readXlsxFile(await exported.body());
  expect(sheets.map((sh) => sh.sheet)).toEqual(["Pagos", "Ajustes y anulaciones", "Movimientos de saldo a favor"]);
  const lines = sheets[0]?.data.slice(1) ?? [];
  expect(lines.filter((l) => l[4] === partial).every((l) => l[7] === "Anulado")).toBe(true);
  expect(lines.some((l) => l[4] === total && l[8] === "Saldo a favor" && l[11] === 400_000)).toBe(true);
  expect(sheets[1]?.data.slice(1).map((l) => [l[3], l[4], l[10]])).toEqual([["Anulación de pago", partial, 400_000]]);

  // Consejo: solo ve, no exporta.
  await loginStaff(page, project, "consejo");
  await page.goto("/admin/pagos");
  await expect(page.getByTestId("payment-totals")).toBeVisible();
  await expect(page.getByRole("link", { name: "Exportar a Excel" })).toHaveCount(0);
  expect((await page.request.get("/admin/pagos/exportar")).status()).toBe(403);
});

test("panel de pagos: abre en el mes en curso y, al filtrar otro mes, cambian tarjetas y lista", async ({ page }) => {
  const project = await loginResident(page, { fees: FEES, ...SETTINGS });
  const expected = expectedBalance();
  const received = await fakeCheckout(page, "APPROVED");
  await page.goto("/portal/pagar");
  await page.getByRole("button", { name: "Pagar con Wompi" }).click();
  await expect(page.getByRole("heading", { name: "Pago aprobado" })).toBeVisible();
  const reference = received[0]?.reference ?? "";
  expect(await sendWebhook(page, reference, expected.total)).toBe(200);

  // Entra sin filtros: del día 1 del mes en curso hasta hoy (Bogotá), visible en «Desde» y «Hasta».
  await loginStaff(page, project, "admin");
  await page.getByRole("link", { name: "Pagos", exact: true }).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(new RegExp(`/admin/pagos\\?from=${monthStart(0)}&to=${TODAY}$`));
  await expect(page.getByLabel("Desde", { exact: true })).toHaveValue(monthStart(0));
  await expect(page.getByLabel("Hasta", { exact: true })).toHaveValue(TODAY);
  const totals = page.getByTestId("payment-totals");
  const paymentLink = page.getByRole("link", { name: new RegExp(reference) }).filter({ visible: true });
  await expect(totals).toContainText(`Recaudado${formatCOP(expected.total)}`);
  await expect(paymentLink).toHaveCount(1);
  // La exportación usa el mismo rango.
  expect(await page.getByRole("link", { name: "Exportar a Excel" }).getAttribute("href")).toContain(`from=${monthStart(0)}&to=${TODAY}`);

  // Otro mes (el anterior): ni el pago ni su recaudo.
  const lastMonthEnd = new Date(Date.UTC(Number(TODAY.slice(0, 4)), Number(TODAY.slice(5, 7)) - 1, 0)).toISOString().slice(0, 10);
  await page.getByLabel("Desde", { exact: true }).fill(monthStart(1));
  await expect(page).toHaveURL(new RegExp(`from=${monthStart(1)}&`));
  await page.getByLabel("Hasta", { exact: true }).fill(lastMonthEnd);
  await expect(page).toHaveURL(new RegExp(`from=${monthStart(1)}&to=${lastMonthEnd}$`));
  await expect(totals).toContainText(`Recaudado${formatCOP(0)}`);
  await expect(paymentLink).toHaveCount(0);

  // Fechas vacías: sin límite de fechas (no vuelve al mes en curso).
  await page.getByLabel("Desde", { exact: true }).fill("");
  await expect(page).toHaveURL(/\?from=&to=\d/);
  await page.getByLabel("Hasta", { exact: true }).fill("");
  await expect(page).toHaveURL(/\/admin\/pagos\?from=&to=$/);
  await expect(page.getByLabel("Desde", { exact: true })).toHaveValue("");
  await expect(totals).toContainText(`Recaudado${formatCOP(expected.total)}`);
  await expect(paymentLink).toHaveCount(1);

  // Un enlace con filtro se respeta tal cual, sin añadir el mes.
  await page.goto("/admin/pagos?q=4-12");
  await expect(page).toHaveURL(/\/admin\/pagos\?q=4-12$/);
  await expect(paymentLink).toHaveCount(1);
});

test("cuotas: el admin genera la ordinaria con vista previa, no se duplica y el consejo solo ve", async ({ page }) => {
  const project = `Proyecto ${randomUUID()}`;
  // Solo los lotes con residente reciben la cuota.
  const lots = [
    { block: "1", lot: "1", status: "sold", resident: true },
    { block: "1", lot: "2", status: "sold", resident: true },
    { block: "1", lot: "3", status: "available" },
  ];
  await page.request.post(`${BACKEND_URL}/seed`, { data: { project, role: "admin", email: `${randomUUID()}@demo.test`, lots } });
  await loginStaff(page, project, "admin");
  await page.goto("/admin/cuotas");
  await expect(page.getByText("No hay cuotas con esos filtros.")).toBeVisible();

  /** Abre «Generar cuotas»: el tipo viene en «Ordinaria». */
  const openGenerate = async () => {
    await page.getByRole("button", { name: "Generar cuotas" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("Tipo")).toHaveValue("ordinary");
    await expect(dialog.getByTestId("month-range")).toBeVisible();
    return dialog;
  };

  let dialog = await openGenerate();
  await dialog.getByLabel("Desde", { exact: true }).selectOption(`${NEXT_YEAR}-01`);
  await dialog.getByLabel("Hasta", { exact: true }).selectOption(`${NEXT_YEAR}-02`);
  await dialog.getByLabel("Valor por lote y mes (pesos)").fill("348.000");
  await dialog.getByLabel("Acta de asamblea").fill("Acta 3 de 2026");
  await dialog.getByRole("button", { name: "Ver vista previa" }).click();
  const preview = dialog.getByTestId("fee-preview");
  await expect(preview).toContainText("Meses2 meses");
  await expect(preview).toContainText("Lotes con residente2 lotes");
  await expect(preview).toContainText("Cuotas nuevas4 cuotas");
  await expect(preview).toContainText(`Valor total${formatCOP(1_392_000)}`);
  await dialog.getByRole("button", { name: "Generar 4 cuotas" }).click();
  await expect(dialog.getByTestId("generation-result")).toContainText("Se generaron 4 cuotas ordinarias");
  await expect(dialog.getByTestId("generation-result")).toContainText(`por ${formatCOP(1_392_000)}.`);
  await dialog.getByRole("button", { name: "Listo" }).click();
  // Una fila por mes, sin manzana ni lote; al desplegarla, sus dos lotes.
  await expect(page.getByText("2 resultados")).toBeVisible();
  await openGroup(page, `Enero de ${NEXT_YEAR}`);
  await expect(page.getByTestId("fee-group-lots").getByRole("link")).toHaveCount(2);

  // Una sola ordinaria por mes: los meses que ya la tienen no se ofrecen.
  dialog = await openGenerate();
  const from = dialog.getByLabel("Desde", { exact: true });
  await expect(from.locator(`option[value="${NEXT_YEAR}-01"]`)).toHaveCount(0);
  await expect(from.locator(`option[value="${NEXT_YEAR}-02"]`)).toHaveCount(0);
  await expect(from.locator(`option[value="${NEXT_YEAR}-03"]`)).toHaveCount(1);
  // Desde diciembre, «Hasta» se detiene antes de enero, que ya tiene cuota.
  const december = `${Number(NEXT_YEAR) - 1}-12`;
  await from.selectOption(december);
  const to = dialog.getByLabel("Hasta", { exact: true });
  await expect(to.locator(`option[value="${december}"]`)).toHaveCount(1);
  await expect(to.locator(`option[value="${NEXT_YEAR}-01"]`)).toHaveCount(0);
  // La extraordinaria sí ofrece los meses que ya tienen la ordinaria.
  await dialog.getByLabel("Tipo").selectOption("extraordinary");
  await expect(from.locator(`option[value="${NEXT_YEAR}-01"]`)).toHaveCount(1);
  await expect(to.locator(`option[value="${NEXT_YEAR}-01"]`)).toHaveCount(1);
  await page.keyboard.press("Escape");

  await page.getByLabel("Filtrar por tipo").selectOption("extraordinary");
  await expect(page).toHaveURL(/kind=extraordinary/);
  await expect(page.getByText("No hay cuotas con esos filtros.")).toBeVisible();

  await loginStaff(page, project, "consejo");
  await page.goto("/admin/cuotas");
  await expect(page.getByText("2 resultados")).toBeVisible();
  await expect(page.getByRole("button", { name: "Generar cuotas" })).toHaveCount(0);
});

test("ajustes: el admin corrige una cuota desde su detalle, ve el historial y el consejo solo ve", async ({ page }) => {
  const project = `Proyecto ${randomUUID()}`;
  await page.request.post(`${BACKEND_URL}/seed`, {
    data: {
      project,
      role: "admin",
      email: `${randomUUID()}@demo.test`,
      lots: [{ block: "1", lot: "1", status: "sold", resident: true }],
    },
  });
  await loginStaff(page, project, "admin");
  await page.goto("/admin/cuotas");
  await page.getByRole("button", { name: "Generar cuotas" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Tipo").selectOption("extraordinary");
  await dialog.getByLabel("Desde", { exact: true }).selectOption(`${NEXT_YEAR}-01`);
  await dialog.getByLabel("Hasta", { exact: true }).selectOption(`${NEXT_YEAR}-01`);
  await dialog.getByLabel("Valor por lote y mes (pesos)").fill("100.000");
  await dialog.getByLabel("Nota").fill("Arreglo del portón de la entrada.");
  await dialog.getByLabel("Acta de asamblea").fill("Acta 4");
  await dialog.getByRole("button", { name: "Ver vista previa" }).click();
  await dialog.getByRole("button", { name: "Generar 1 cuota" }).click();
  await dialog.getByRole("button", { name: "Listo" }).click();

  const january = `Enero de ${NEXT_YEAR}`;
  await openGroup(page, january);
  await page.getByTestId("fee-group-lots").getByRole("link", { name: /Manzana 1 · Lote 1/ }).click();
  await expect(page.getByRole("heading", { name: `Cuota de ${january}` })).toBeVisible();
  await expect(page.getByText("Esta cuota no tiene ajustes.")).toBeVisible();

  await page.getByRole("button", { name: "Registrar ajuste" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Valor del ajuste (pesos)").fill("0");
  await form.getByLabel("Motivo").fill("Error de digitación");
  await form.getByRole("button", { name: "Revisar ajuste" }).click();
  await expect(form.getByRole("alert")).toHaveText("El ajuste no puede ser cero.");
  // Lo máximo que se puede disminuir es todo el capital de la cuota.
  await form.getByLabel("Valor del ajuste (pesos)").fill("-100.001");
  await form.getByRole("button", { name: "Revisar ajuste" }).click();
  await expect(form.getByRole("alert")).toHaveText(
    "El capital de la cuota no puede quedar por debajo de $0. Lo máximo que se puede disminuir es $100.000.",
  );
  // Aviso de confirmación: capital nuevo y saldo a favor (sin pagos, no genera). Nada se registra aún.
  await form.getByLabel("Valor del ajuste (pesos)").fill("-20.000");
  await form.getByRole("button", { name: "Revisar ajuste" }).click();
  await expect(form.getByTestId("adjustment-preview")).toContainText(`${formatCOP(100_000)} → ${formatCOP(80_000)}`);
  await expect(form.getByTestId("adjustment-preview-credit")).toHaveText("Este ajuste no genera saldo a favor.");
  await form.getByRole("button", { name: "Confirmar ajuste" }).click();
  await expect(form).toHaveCount(0);

  const history = page.getByRole("list", { name: "Historial de ajustes" }).getByRole("listitem");
  await expect(history).toHaveCount(1);
  await expect(history.first()).toContainText("Error de digitación");
  await expect(history.first()).toContainText(`-${formatCOP(20_000)}`);
  await expect(page.getByTestId("fee-summary")).toContainText(`Valor de la cuota${formatCOP(80_000)}`);

  await loginStaff(page, project, "consejo");
  await page.goto("/admin/cuotas");
  await openGroup(page, january);
  // El valor del ajuste se ve en la lista: $100.000 − $20.000.
  const lotLink = page.getByTestId("fee-group-lots").getByRole("link", { name: /Manzana 1 · Lote 1/ });
  await expect(lotLink).toContainText(`${formatCOP(80_000)}(ajustada)`);
  await lotLink.click();
  await expect(page.getByRole("list", { name: "Historial de ajustes" }).getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Registrar ajuste" })).toHaveCount(0);
});

test("extraordinaria: el admin la crea con nota, el residente la ve, se corrige y un lote vendido después elige", async ({ page }) => {
  const project = await loginResident(page, { fees: [] });
  await loginStaff(page, project, "admin");
  await page.request.post(`${BACKEND_URL}/seed`, {
    data: { joinProject: project, role: "admin", email: `${randomUUID()}@demo.test`, lots: [{ block: "7", lot: "1", status: "available" }] },
  });
  const month = monthStart(0).slice(0, 7);
  const note = "Reparación del tanque de agua <b>comunal</b>.";

  await page.goto("/admin/cuotas");
  await page.getByRole("button", { name: "Generar cuotas" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Tipo").selectOption("extraordinary");
  await dialog.getByLabel("Desde", { exact: true }).selectOption(month);
  await dialog.getByLabel("Hasta", { exact: true }).selectOption(month);
  await dialog.getByLabel("Valor por lote y mes (pesos)").fill("90.000");
  // Sin nota (o con una muy corta) no se genera; el acta es opcional.
  await expect(dialog.getByText("Explica el motivo de la cuota. El residente también verá esta nota.")).toBeVisible();
  await dialog.getByLabel("Nota").fill("Corta");
  await dialog.getByRole("button", { name: "Ver vista previa" }).click();
  await expect(dialog.getByLabel("Nota")).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByText("La nota debe tener al menos 10 caracteres.")).toBeVisible();
  await dialog.getByLabel("Nota").fill(note);
  await dialog.getByRole("button", { name: "Ver vista previa" }).click();
  await expect(dialog.getByTestId("fee-preview")).toContainText(note);
  await dialog.getByRole("button", { name: "Generar 1 cuota" }).click();
  await dialog.getByRole("button", { name: "Listo" }).click();
  // La nota se ve en Cuotas como texto, no como HTML.
  await expect(page.getByTestId("fee-group-note").filter({ visible: true })).toContainText(note);

  // El residente la ve junto a la cuota, en el inicio y en el pago.
  await enterPortal(page, project);
  await expect(page.getByTestId("home-fee-note")).toHaveText(`Nota: ${note}`);
  await page.goto("/portal/pagar");
  await expect(page.getByTestId("fee-note").filter({ visible: true }).first()).toContainText(note);

  // El admin corrige valor y nota: un ajuste al lote que ya la tenía.
  await loginStaff(page, project, "admin");
  await page.goto("/admin/cuotas");
  const monthName = (await page.getByRole("button", { name: /^Corregir la cuota extraordinaria de / }).filter({ visible: true }).first().getAttribute("aria-label"))?.replace("Corregir la cuota extraordinaria de ", "") ?? "";
  await page.getByRole("button", { name: `Corregir la cuota extraordinaria de ${monthName}` }).filter({ visible: true }).first().click();
  const edit = page.getByRole("dialog");
  await edit.getByLabel("Valor por lote (pesos)").fill("100.000");
  await edit.getByLabel("Nota").fill("Reparación del tanque de agua comunal y de la bomba.");
  await edit.getByRole("button", { name: "Revisar el cambio" }).click();
  const summary = edit.getByTestId("extra-fee-edit-preview");
  await expect(summary).toContainText(formatCOP(90_000));
  await expect(summary).toContainText(formatCOP(100_000));
  await expect(summary).toContainText("Reparación del tanque de agua comunal y de la bomba.");
  await edit.getByRole("button", { name: "Guardar el cambio" }).click();
  await expect(edit.getByRole("status")).toContainText("Se registró un ajuste a 1 lote.");
  await edit.getByRole("button", { name: "Listo" }).click();

  // El lote 7-1 pasa a vendido: elige la extraordinaria del mes en curso, con su nota y valor nuevos.
  await page.goto("/admin/lotes?q=7-1");
  await page.getByRole("button", { name: "Editar manzana 7, lote 1" }).filter({ visible: true }).click();
  const lot = page.getByRole("dialog");
  await lot.getByLabel("Estado", { exact: true }).selectOption({ label: "Con propietario" });
  const section = lot.getByRole("group", { name: "Residente del lote" });
  await section.getByLabel("Crear un residente nuevo").check();
  await lot.getByLabel("Nombre completo").fill("Pedro Ruiz");
  await lot.getByLabel("Cédula").fill("79000222");
  await lot.getByLabel("Fecha").fill(TODAY);
  await lot.getByLabel("Medio").selectOption("paper");
  const choice = lot.getByTestId("extra-fee-choice");
  await expect(choice).toContainText(formatCOP(100_000));
  await expect(lot.getByTestId("extra-fee-note")).toHaveText("Nota: Reparación del tanque de agua comunal y de la bomba.");
  // Sin elección no se guarda.
  await lot.getByRole("button", { name: "Guardar" }).click();
  await expect(lot.getByRole("alert").filter({ hasText: "elige qué hacer con cada una" })).toBeVisible();
  await choice.getByLabel(/Otro monto/).check();
  await choice.getByLabel("Monto de este mes (pesos)").fill("40.000");
  await lot.getByRole("button", { name: "Guardar" }).click();
  await expect(lot).toBeHidden();

  // El lote tiene la extraordinaria por el valor elegido, con su nota.
  await page.goto("/admin/cuotas?kind=extraordinary");
  await openGroup(page, monthName);
  const lotLink = page.getByTestId("fee-group-lots").filter({ visible: true }).getByRole("link", { name: /Manzana 7 · Lote 1/ });
  await expect(lotLink).toContainText(formatCOP(40_000));
  await lotLink.click();
  await expect(page.getByTestId("fee-note")).toContainText("Reparación del tanque de agua comunal y de la bomba.");
});

test("multas: el admin registra una a un lote y el residente la ve como «Multa», sin intereses", async ({ page }) => {
  const project = await loginResident(page, { fees: [{ period: monthStart(1), amount: 348_000 }], ...SETTINGS });
  await loginStaff(page, project, "admin");
  // El lote del residente (4-12) debe estar vendido para recibir multas.
  await page.request.post(`${BACKEND_URL}/seed`, {
    data: { joinProject: project, role: "admin", email: `${randomUUID()}@demo.test`, lots: [{ block: "7", lot: "1", status: "available" }] },
  });
  await page.goto("/admin/cuotas");
  await page.getByRole("button", { name: "Registrar multa" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Mes", { exact: true }).selectOption(monthStart(1).slice(5, 7));
  await form.getByLabel("Año").selectOption(monthStart(1).slice(0, 4));
  await form.getByLabel("Manzana").fill("7");
  await form.getByLabel("Lote").fill("1");
  await form.getByLabel("Valor de la multa (pesos)").fill("80.000");
  await form.getByLabel("Motivo").fill("Ruido después de las 10 p. m.");
  await form.getByLabel("Acta o decisión del consejo").fill("Decisión del consejo 3");
  await form.getByRole("button", { name: "Registrar multa" }).click();
  await expect(form.getByRole("alert")).toHaveText("Ese lote no tiene propietario: solo los lotes con propietario reciben multas.");
  await form.getByLabel("Manzana").fill("4");
  await form.getByLabel("Lote").fill("12");
  await form.getByRole("button", { name: "Registrar multa" }).click();
  await expect(form).toHaveCount(0);
  await page.getByLabel("Filtrar por tipo").selectOption("fine");
  await expect(page).toHaveURL(/kind=fine/);
  // El motivo se ve al desplegar los lotes del mes de la multa.
  await page.getByRole("button", { name: /^Ver los lotes de / }).filter({ visible: true }).first().click();
  await expect(page.getByTestId("fee-group-lots").filter({ visible: true })).toContainText("Ruido después de las 10 p. m.");

  // El residente la ve en su saldo como «Multa», sin intereses aunque esté vencida.
  await page.context().clearCookies();
  await page.goto("/");
  await page.getByRole("combobox", { name: "Proyecto" }).click();
  await page.getByPlaceholder("Buscar proyecto…").fill(project);
  await page.getByRole("option", { name: project }).click();
  await page.getByLabel("Manzana").fill("4");
  await page.getByLabel("Lote").fill("12");
  await page.getByLabel("Número de cédula").fill(CEDULA);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/portal$/);
  await page.goto("/portal/pagar");
  const fine = page.getByRole("list", { name: "Cuotas pendientes" }).getByRole("listitem").filter({ hasText: "Multa ·" });
  await expect(fine).toHaveCount(1);
  await expect(fine).toContainText("no genera intereses");
  await expect(fine.getByTestId("fine-reason")).toHaveText("Motivo: Ruido después de las 10 p. m.");
  await expect(fine).toContainText(amountLine("Mora al día de hoy", 0));
  await expect(fine).toContainText(amountLine("Capital", 80_000));
});

test("comprobante: el residente lo abre desde su historial y lo imprime; otro lote no lo ve; el panel lo enlaza", async ({ page }) => {
  const project = await loginResident(page, { fees: FEES, ...SETTINGS });
  const expected = expectedBalance();
  const received = await fakeCheckout(page, "APPROVED");
  await page.goto("/portal/pagar");
  await page.getByRole("button", { name: "Pagar con Wompi" }).click();
  await expect(page.getByRole("heading", { name: "Pago aprobado" })).toBeVisible();
  const reference = received[0]?.reference ?? "";
  expect(await sendWebhook(page, reference, expected.total)).toBe(200);

  await page.goto("/portal/pagos");
  await page.getByRole("link", { name: "Ver comprobante n.º 1" }).click();
  await expect(page).toHaveURL(/\/portal\/pagos\/[0-9a-f-]+\/comprobante$/);
  const receiptUrl = page.url();
  const receipt = page.getByTestId("receipt");
  await expect(receipt.getByTestId("receipt-number")).toHaveText("N.º 1");
  await expect(receipt).toContainText(brand.legalName);
  await expect(receipt.getByTestId("receipt-nit")).toHaveText("NIT 902.122.046-4");
  await expect(receipt.getByTestId("receipt-contact")).toContainText("URB EL EMPEDRADO CS 20, Acacías, Meta, Colombia");
  await expect(receipt.getByTestId("receipt-contact")).toContainText("Tel. +57 322 894 7812");
  await expect(receipt.getByRole("img", { name: brand.logos.compact.alt })).toBeVisible();
  await expect(receipt).toContainText(project);
  await expect(receipt).toContainText("Manzana 4 · Lote 12");
  await expect(receipt.getByTestId("receipt-amount")).toHaveText(formatCOP(expected.total));
  await expect(receipt).toContainText("PSE");
  await expect(receipt).toContainText(transactionIds.get(reference) ?? "");
  // Una fila por cuota imputada, con mora y capital.
  await expect(receipt.getByRole("row")).toHaveCount(1 + FEES.length + 1);
  // Sin cédula ni nombre del residente.
  await expect(receipt).not.toContainText(CEDULA.slice(-4));
  await expect(receipt).not.toContainText("Laura");
  await expect(page.getByRole("button", { name: "Descargar PDF" })).toBeVisible();

  // Al imprimir solo queda el comprobante: sin menú, barra superior ni botones.
  await page.emulateMedia({ media: "print" });
  await expect(receipt).toBeVisible();
  await expect(page.getByRole("button", { name: "Descargar PDF" })).toBeHidden();
  await expect(page.getByRole("navigation", { name: "Navegación principal" })).toBeHidden();
  await page.emulateMedia({ media: "screen" });

  // Otro residente (otro proyecto) no puede abrirlo con el mismo enlace.
  await page.context().clearCookies();
  await loginResident(page, { fees: FEES, ...SETTINGS });
  // Con streaming, Next responde 200 y muestra su página 404: lo que importa es que no llegue ningún dato.
  const denied = await page.goto(receiptUrl);
  await expect(page.getByRole("heading", { name: "404" })).toBeVisible();
  await expect(page.getByTestId("receipt")).toHaveCount(0);
  const html = (await denied?.text()) ?? "";
  expect(html).not.toContain(reference);
  expect(html).not.toContain(transactionIds.get(reference) ?? "-");

  // El panel lo enlaza desde el detalle del pago (consejo: solo lectura).
  await loginStaff(page, project, "consejo");
  await page.goto("/admin/pagos");
  await page.getByRole("link", { name: new RegExp(reference) }).filter({ visible: true }).click();
  await page.getByRole("link", { name: "Ver comprobante" }).click();
  await expect(page.getByTestId("receipt-number")).toHaveText("N.º 1");
  await expect(page.getByTestId("receipt-amount")).toHaveText(formatCOP(expected.total));
});

test("saldos del lote: desde /admin/lotes, con las mismas cifras que el portal", async ({ page }) => {
  const project = await loginResident(page, { fees: FEES, ...SETTINGS });
  const expected = expectedBalance();
  await expect(page.getByTestId("home-balance")).toHaveText(formatCOP(expected.total));

  // El consejo (solo lectura) también lo ve.
  await loginStaff(page, project, "consejo");
  await page.goto("/admin/lotes");
  await page.getByRole("link", { name: "Saldos de la manzana 4, lote 12" }).click();
  await expect(page).toHaveURL(/\/admin\/lotes\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "Manzana 4 · Lote 12" })).toBeVisible();

  const section = page.getByRole("region", { name: "Saldo del lote" });
  await expect(section).toContainText(`Capital pendiente${formatCOP(expected.capital)}`);
  await expect(section).toContainText(`Mora${formatCOP(expected.interest)}`);
  await expect(section).toContainText(`Total a pagar hoy${formatCOP(expected.total)}`);
  const rows = page.getByTestId("pending-fee");
  await expect(rows).toHaveCount(expected.fees.length);
  for (const [i, fee] of expected.fees.entries()) {
    await expect(rows.nth(i)).toContainText(formatCOP(fee.capital));
    await expect(rows.nth(i)).toContainText(formatCOP(fee.interest));
  }
});

test("saldos del lote: si falta el IBC, dice cuál a la administración y enlaza a Mora", async ({ page }) => {
  const project = await loginResident(page, { fees: [{ period: "2020-01-01", amount: 300_000 }] });
  await loginStaff(page, project, "admin");
  await page.goto("/admin/lotes");
  await page.getByRole("link", { name: "Saldos de la manzana 4, lote 12" }).click();
  const alert = page.getByTestId("missing-parameter");
  await expect(alert).toContainText("Falta registrar el IBC certificado de 2020-01.");
  await expect(alert).not.toContainText(BALANCE_UNAVAILABLE);
  await expect(alert.getByRole("link", { name: "Registrar en Mora" })).toHaveAttribute("href", "/admin/mora");
});

test("saldos del lote: otro proyecto no lo abre por URL", async ({ page }) => {
  const project = await loginResident(page, { fees: FEES, ...SETTINGS });
  await loginStaff(page, project, "admin");
  await page.goto("/admin/lotes");
  const lotUrl = await page.getByRole("link", { name: "Saldos de la manzana 4, lote 12" }).getAttribute("href");
  expect(lotUrl).toMatch(/^\/admin\/lotes\/[0-9a-f-]{36}$/);

  // Otro proyecto: el lote no existe para él.
  const other = `Proyecto ${randomUUID()}`;
  await page.request.post(`${BACKEND_URL}/seed`, { data: { project: other, cedula: CEDULA, fees: FEES, ...SETTINGS } });
  await loginStaff(page, other, "admin");
  await page.goto(lotUrl ?? "");
  await expect(page.getByRole("heading", { name: "404" })).toBeVisible();
  await expect(page.getByText("Manzana 4 · Lote 12")).toHaveCount(0);
});

/** Cuota ordinaria dentro de dos meses: ya generada, pero aún no se cobra (no suma al total de hoy). */
const FUTURE_FEE = { period: monthStart(-2), amount: 300_000 };

/** Abona 400.000 y paga el total: el segundo pago deja $400.000 a favor y el lote queda al día. */
async function payWithCredit(page: Page, expected: ReturnType<typeof expectedBalance>) {
  const received = await fakeCheckout(page, "APPROVED");
  await page.goto("/portal/pagar");
  await page.getByLabel(/Abonar otro valor/).check();
  await page.getByLabel("Valor del abono").fill("400.000");
  await page.getByRole("button", { name: "Pagar con Wompi" }).click();
  await expect(page.getByRole("heading", { name: "Pago aprobado" })).toBeVisible();
  await page.goto("/portal/pagar");
  await page.getByRole("button", { name: "Pagar con Wompi" }).click();
  await expect(page.getByRole("heading", { name: "Pago aprobado" })).toBeVisible();
  expect(await sendWebhook(page, received[0]?.reference ?? "", 400_000)).toBe(200);
  expect(await sendWebhook(page, received[1]?.reference ?? "", expected.total)).toBe(200);
}

test("saldo a favor: no se aplica solo; el admin lo aplica y el residente ve la cuota rebajada, y registra una devolución", async ({ page }) => {
  const project = await loginResident(page, { fees: [...FEES, FUTURE_FEE], ...SETTINGS });
  const expected = expectedBalance();
  await payWithCredit(page, expected);

  // El residente: al día, con el saldo a favor pendiente de decidir; la próxima cuota, completa.
  await page.goto("/portal/pagar");
  await expect(page.getByTestId("credit")).toContainText("$400.000");
  await expect(page.getByTestId("credit")).toContainText("La administración decidirá si lo aplica a tu próxima cuota o te lo devuelve.");
  await expect(page.getByTestId("advance-amount")).toHaveText(formatCOP(300_000));

  // La alerta lleva al lote para decidir.
  await loginStaff(page, project, "admin");
  await page.goto("/admin/alertas");
  const alert = page.getByRole("list", { name: "Alertas de pagos" }).getByRole("listitem");
  await expect(alert).toContainText("No se aplica solo");
  await alert.getByRole("link", { name: "Decidir en el lote" }).click();
  await expect(page).toHaveURL(/\/admin\/lotes\/[0-9a-f-]{36}$/);

  const section = page.getByRole("region", { name: "Saldo del lote" });
  await expect(section).toContainText(`Total a pagar hoy${formatCOP(0)}`);
  await expect(section).toContainText(`Saldo a favor${formatCOP(400_000)}`);
  await expect(section).toContainText("Pendiente de decidir");
  await expect(page.getByTestId("pending-fee")).toHaveCount(0);
  await expect(page.getByTestId("upcoming-fee")).toHaveCount(1);
  await expect(page.getByTestId("upcoming-fee")).toContainText(formatCOP(300_000));

  // Aplica 100.000: la vista previa muestra cuánto baja la cuota.
  const credit = page.getByTestId("lot-credit");
  await credit.getByRole("button", { name: "Aplicar a cuotas" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Valor a aplicar (pesos)").fill("100.000");
  await dialog.getByRole("button", { name: "Ver cómo quedan las cuotas" }).click();
  await expect(dialog.getByTestId("credit-application-preview")).toContainText(`${formatCOP(300_000)} → ${formatCOP(200_000)}`);
  await dialog.getByRole("button", { name: "Confirmar aplicación" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(credit.getByTestId("credit-available")).toHaveText(formatCOP(300_000));
  await expect(page.getByTestId("upcoming-fee")).toContainText(formatCOP(200_000));
  await expect(credit.getByTestId("credit-movement")).toContainText(`Aplicado a cuotas: ${formatCOP(100_000)}`);

  // Registra una devolución de 50.000: lo disponible baja.
  await credit.getByRole("button", { name: "Registrar devolución" }).click();
  await dialog.getByLabel("Valor devuelto (pesos)").fill("50.000");
  await dialog.getByLabel("Medio").selectOption("bank_transfer");
  await dialog.getByLabel("Referencia").fill("TRF-0001");
  await dialog.getByRole("button", { name: "Registrar devolución" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(credit.getByTestId("credit-available")).toHaveText(formatCOP(250_000));
  await expect(section).toContainText(`Saldo a favor${formatCOP(250_000)}`);
  await expect(credit.getByTestId("credit-movement").nth(1)).toContainText("Ref. TRF-0001");

  // El consejo solo ve.
  const lotUrl = page.url();
  await loginStaff(page, project, "consejo");
  await page.goto(lotUrl);
  await expect(page.getByTestId("credit-available")).toHaveText(formatCOP(250_000));
  await expect(page.getByRole("button", { name: "Aplicar a cuotas" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Registrar devolución" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Anular" })).toHaveCount(0);

  // El residente ve la próxima cuota rebajada y su saldo a favor restante.
  await enterPortal(page, project);
  await expect(page.getByTestId("home-credit")).toHaveText(`Saldo a favor: ${formatCOP(250_000)}`);
  await page.goto("/portal/pagar");
  await expect(page.getByTestId("advance-amount")).toHaveText(formatCOP(200_000));
});

test("con el mes al día, el panel y el portal muestran $0 a pagar hoy", async ({ page }) => {
  const project = await loginResident(page, { fees: [...FEES, FUTURE_FEE], ...SETTINGS });
  const expected = expectedBalance();
  const received = await fakeCheckout(page, "APPROVED");
  await page.goto("/portal/pagar");
  await page.getByRole("button", { name: "Pagar con Wompi" }).click();
  await expect(page.getByRole("heading", { name: "Pago aprobado" })).toBeVisible();
  expect(await sendWebhook(page, received[0]?.reference ?? "", expected.total)).toBe(200);

  await page.goto("/portal");
  await expect(page.getByTestId("home-balance")).toHaveText(formatCOP(0));

  await loginStaff(page, project, "admin");
  await page.goto("/admin/lotes");
  await page.getByRole("link", { name: "Saldos de la manzana 4, lote 12" }).click();
  const section = page.getByRole("region", { name: "Saldo del lote" });
  await expect(section).toContainText(`Total a pagar hoy${formatCOP(0)}`);
  await expect(section).toContainText(`Capital pendiente${formatCOP(0)}`);
  await expect(page.getByTestId("pending-fee")).toHaveCount(0);
  // La cuota futura va aparte y no suma.
  await expect(page.getByTestId("upcoming-fee")).toContainText(formatCOP(300_000));
});

test("con cuotas por pagar y saldo a favor, el portal avisa del saldo y el total no lo descuenta", async ({ page }) => {
  await loginResident(page, { fees: FEES, ...SETTINGS });
  const expected = expectedBalance();
  const received = await fakeCheckout(page, "APPROVED");
  // Abona 400.000 y paga el total: el segundo pago deja 400.000 a favor.
  await page.goto("/portal/pagar");
  await page.getByLabel(/Abonar otro valor/).check();
  await page.getByLabel("Valor del abono").fill("400.000");
  await page.getByRole("button", { name: "Pagar con Wompi" }).click();
  await expect(page.getByRole("heading", { name: "Pago aprobado" })).toBeVisible();
  await page.goto("/portal/pagar");
  await page.getByRole("button", { name: "Pagar con Wompi" }).click();
  await expect(page.getByRole("heading", { name: "Pago aprobado" })).toBeVisible();
  const [partial, total] = [received[0]?.reference ?? "", received[1]?.reference ?? ""];
  expect(await sendWebhook(page, partial, 400_000)).toBe(200);
  expect(await sendWebhook(page, total, expected.total)).toBe(200);

  // Wompi anula el abono: las cuotas vuelven a deber lo que cubría y el saldo a favor sigue sin decidir.
  const partialTx = transactionIds.get(partial) ?? "";
  await page.request.post(`${BACKEND_URL}/wompi/transactions`, {
    data: { id: partialTx, reference: partial, amount_in_cents: 40_000_000, status: "VOIDED" },
  });
  const voided = webhookBody({ id: partialTx, status: "VOIDED", amountInCents: 40_000_000, reference: partial });
  expect((await page.request.post("/api/webhooks/wompi", { data: voided, headers: { "content-type": "application/json" } })).status()).toBe(200);

  await page.goto("/portal/pagar");
  await expect(page.getByTestId("fee-card").first()).toBeVisible();
  const notice = page.getByTestId("credit");
  await expect(notice).toContainText("Tienes un saldo a favor de $400.000");
  await expect(notice).toContainText("El total a pagar no lo descuenta");
  await expect(notice).toContainText("La administración decidirá si lo aplica a tu próxima cuota o te lo devuelve.");
  // Se debe todo lo que cubría el abono anulado, sin restar el saldo a favor.
  await expect(page.getByTestId("balance-total")).toHaveText(formatCOP(400_000));
});
