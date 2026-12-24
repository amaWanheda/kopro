import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

import { todayInBogota } from "../src/lib/dates";
import { BACKEND_URL } from "./support/env";

/**
 * Revisión móvil: a 320 y 375 px, ninguna ruta principal se desplaza en
 * horizontal y ninguna etiqueta de la barra inferior ocupa más de una línea.
 * Con nombres largos e importes de $100.000.000 para forzar los peores casos.
 */

const PASSWORD = "clave-de-prueba";
const CEDULA = "1020304050";
const LONG_NAME = "Parcelación Campestre Monteluz Reservado Etapa II del Oriente Antioqueño";
const WIDTHS = [320, 375] as const;

function monthStart(back: number): string {
  const [y, m] = todayInBogota().split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 - back, 1)).toISOString().slice(0, 10);
}

/** Ancho de la página frente al de la pantalla: el emulador móvil ensancha la ventana si algo se sale. */
async function expectNoHorizontalScroll(page: Page, width: number, route: string) {
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scrollWidth, `${route} a ${width} px se desplaza en horizontal`).toBeLessThanOrEqual(width);
}

async function expectSingleLineNavLabels(page: Page, width: number, route: string) {
  const labels = page.locator("[data-slot=bottom-nav-label]");
  const count = await labels.count();
  if (count === 0) return;
  const lines = await labels.evaluateAll((els) =>
    els.map((el) => {
      const style = getComputedStyle(el);
      const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.25;
      return { text: el.textContent ?? "", lines: Math.round(el.getBoundingClientRect().height / lineHeight) };
    }),
  );
  for (const label of lines) {
    expect(label.lines, `«${label.text}» en ${route} a ${width} px ocupa más de una línea`).toBe(1);
  }
}

/** El tamaño lo fija cada prueba: basta con correrla en el proyecto «movil». */
const onlyOnce = () => test.skip(test.info().project.name !== "movil", "Basta con una corrida");

async function checkRoutes(page: Page, width: number, routes: readonly string[]) {
  for (const route of routes) {
    await page.goto(route);
    await page.waitForLoadState("networkidle");
    await expectNoHorizontalScroll(page, width, route);
    await expectSingleLineNavLabels(page, width, route);
  }
}

for (const width of WIDTHS) {
  test.describe(`a ${width} px`, () => {
    test.use({ viewport: { width, height: 740 }, isMobile: true, hasTouch: true });

    test("las páginas públicas no se desbordan", async ({ page }) => {
      onlyOnce();
      await checkRoutes(page, width, ["/", "/admin/ingresar", "/admin/ingresar/olvide"]);
    });

    test("el panel no se desborda y la barra inferior va en una línea", async ({ page }) => {
      onlyOnce();
      const project = `${LONG_NAME} ${randomUUID().slice(0, 8)}`;
      const email = `${randomUUID()}@demo.test`;
      await page.request.post(`${BACKEND_URL}/seed`, {
        data: { project, cedula: CEDULA, fees: [{ period: monthStart(1), amount: 100_000_000 }], lateRatePct: "25" },
      });
      const seeded = await page.request.post(`${BACKEND_URL}/seed`, {
        data: { joinProject: project, role: "admin", email, password: PASSWORD },
      });
      expect(seeded.ok()).toBe(true);
      await page.goto("/admin/ingresar");
      await page.getByLabel("Correo").fill(email);
      await page.getByLabel("Contraseña").fill(PASSWORD);
      await page.getByRole("button", { name: "Ingresar" }).click();
      await expect(page).toHaveURL(/\/admin$/);

      await checkRoutes(page, width, [
        "/admin",
        "/admin/lotes",
        "/admin/residentes",
        "/admin/cuotas",
        "/admin/pagos",
        "/admin/mora",
        "/admin/alertas",
        "/admin/cuenta",
        "/admin/secciones",
      ]);
      // La barra inferior usa la etiqueta corta.
      await expect(page.locator("[data-slot=bottom-nav-label]", { hasText: /^Pagos$/ })).toBeVisible();

      await page.goto("/admin/lotes");
      const hrefs = await page.locator("a[href^='/admin/lotes/']").evaluateAll((links) => links.map((a) => a.getAttribute("href") ?? ""));
      const lot = hrefs.find((h) => /^\/admin\/lotes\/[0-9a-f-]{36}/.test(h));
      expect(lot, "detalle de un lote").toBeDefined();
      await checkRoutes(page, width, [lot ?? ""]);
    });

    test("el portal no se desborda y la barra inferior va en una línea", async ({ page }) => {
      onlyOnce();
      const project = `${LONG_NAME} ${randomUUID().slice(0, 8)}`;
      const fees = [3, 2, 1, 0].map((back) => ({ period: monthStart(back), amount: 100_000_000 }));
      const ibc = Object.fromEntries([0, 1, 2, 3].map((b) => [monthStart(b), "17.5"]));
      const seeded = await page.request.post(`${BACKEND_URL}/seed`, {
        data: { project, cedula: CEDULA, fees, lateRatePct: "25", minPartialPayment: 50_000, ibc },
      });
      expect(seeded.ok()).toBe(true);
      await page.goto("/");
      await page.getByRole("combobox", { name: "Proyecto" }).click();
      await page.getByPlaceholder("Buscar proyecto…").fill(project);
      await page.getByRole("option", { name: project }).click();
      await page.getByLabel("Manzana").fill("4");
      await page.getByLabel("Lote").fill("12");
      await page.getByLabel("Número de cédula").fill(CEDULA);
      await page.getByRole("button", { name: "Ingresar" }).click();
      await expect(page).toHaveURL(/\/portal$/);

      await checkRoutes(page, width, ["/portal", "/portal/pagar", "/portal/pagos", "/portal/secciones"]);
    });
  });
}

type Box = { left: number; right: number; top: number; bottom: number };

/** Caja del campo y de la tarjeta que lo contiene (el ancestro más cercano con borde). */
async function fieldAndCard(page: Page, label: string): Promise<{ field: Box; card: Box; css: Record<string, string> }> {
  return page.getByLabel(label, { exact: true }).evaluate((input) => {
    const box = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    };
    let card: Element | null = input.parentElement;
    while (card && getComputedStyle(card).borderTopWidth === "0px") card = card.parentElement;
    const style = getComputedStyle(input);
    const parent = input.parentElement ? getComputedStyle(input.parentElement) : null;
    return {
      field: box(input),
      card: box(card ?? document.body),
      css: {
        appearance: style.appearance,
        minWidth: style.minWidth,
        width: style.width,
        parentWidth: parent?.width ?? "",
        parentMinWidth: parent?.minWidth ?? "",
      },
    };
  });
}

// Chromium no reproduce el ancho mínimo propio de `type="date"` en Safari de iOS:
// además de las cajas, se comprueba el CSS que lo evita allí.
for (const width of [320, 375, 430] as const) {
  test(`a ${width} px los filtros de fecha de Pagos no se superponen ni se salen de la tarjeta`, async ({ page }) => {
    onlyOnce();
    await page.setViewportSize({ width, height: 800 });
    await signInAdmin(page);
    await page.goto("/admin/pagos");
    await expect(page.getByText("Desde", { exact: true })).toBeVisible();
    await expect(page.getByText("Hasta", { exact: true })).toBeVisible();

    for (const value of ["", todayInBogota()]) {
      if (value) {
        await page.getByLabel("Desde", { exact: true }).fill(value);
        await expect(page).toHaveURL(/from=/);
        await page.getByLabel("Hasta", { exact: true }).fill(value);
        await expect(page).toHaveURL(/to=/);
      }
      const from = await fieldAndCard(page, "Desde");
      const to = await fieldAndCard(page, "Hasta");
      const side = from.field.right <= to.field.left;
      const stacked = from.field.bottom <= to.field.top;
      expect(side || stacked, `a ${width} px «Desde» y «Hasta» se superponen (${value || "vacíos"})`).toBe(true);
      if (width === 320) expect(stacked, "a 320 px van uno debajo del otro").toBe(true);
      for (const { field, card, css } of [from, to]) {
        expect(field.left).toBeGreaterThanOrEqual(card.left);
        expect(field.right).toBeLessThanOrEqual(card.right);
        expect(field.right).toBeLessThanOrEqual(width);
        expect(css).toMatchObject({ appearance: "none", minWidth: "0px", width: css.parentWidth, parentMinWidth: "0px" });
      }
      await expectNoHorizontalScroll(page, width, `/admin/pagos ${value || "vacío"}`);
    }
  });
}

async function signInAdmin(page: Page) {
  const project = `${LONG_NAME} ${randomUUID().slice(0, 8)}`;
  const email = `${randomUUID()}@demo.test`;
  const seeded = await page.request.post(`${BACKEND_URL}/seed`, {
    data: { project, role: "admin", email, password: PASSWORD },
  });
  expect(seeded.ok()).toBe(true);
  await page.goto("/admin/ingresar");
  await page.getByLabel("Correo").fill(email);
  await page.getByLabel("Contraseña").fill(PASSWORD);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/admin$/);
}
