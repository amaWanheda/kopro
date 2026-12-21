import { expect, type Page, test } from "@playwright/test";
import { randomUUID } from "node:crypto";

import { brand } from "../src/config/brand";
import { BACKEND_URL } from "./support/env";

/**
 * PWA del portal: se puede instalar con el manifest actual, el service worker solo guarda
 * recursos estáticos y la página sin conexión, y sin internet muestra esa página.
 */

const CEDULA = "1020304050";

async function loginResident(page: Page) {
  const project = `Proyecto ${randomUUID()}`;
  const seeded = await page.request.post(`${BACKEND_URL}/seed`, {
    data: { project, cedula: CEDULA },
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
}

/** URLs guardadas en todas las cachés del service worker. */
const cachedUrls = (page: Page) =>
  page.evaluate(async () => {
    const urls: string[] = [];
    for (const name of await caches.keys()) {
      for (const request of await (await caches.open(name)).keys()) urls.push(new URL(request.url).pathname);
    }
    return urls;
  });

test("el portal se puede instalar con el manifest actual", async ({ page }) => {
  await loginResident(page);
  const manifest = await (await page.request.get("/manifest.webmanifest")).json();
  expect(manifest).toMatchObject({ name: brand.name, start_url: "/portal", display: "standalone" });
  for (const icon of manifest.icons as { src: string; type: string }[]) {
    const response = await page.request.get(icon.src);
    expect(response.ok(), icon.src).toBe(true);
    expect(response.headers()["content-type"]).toBe(icon.type);
  }

  // Los mismos criterios que usa Chrome para ofrecer «Instalar app».
  const cdp = await page.context().newCDPSession(page);
  const { installabilityErrors } = await cdp.send("Page.getInstallabilityErrors");
  expect(installabilityErrors).toEqual([]);
});

test("el service worker guarda solo estáticos y la página sin conexión; sin internet la muestra", async ({ page, context }) => {
  await loginResident(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  // Recorre páginas con saldo y pagos para comprobar que no se guardan.
  for (const path of ["/portal/pagar", "/portal/pagos", "/portal"]) await page.goto(path);

  const urls = await cachedUrls(page);
  expect(urls).toContain("/sin-conexion");
  for (const url of urls) {
    expect(url, `no debería guardarse ${url}`).toMatch(/^\/(?:sin-conexion$|manifest\.webmanifest$|icon\.png$|apple-icon\.png$|_next\/static\/|brand\/|icons\/)/);
  }

  await context.setOffline(true);
  await page.goto("/portal/pagar");
  await expect(page.getByRole("heading", { name: "Sin conexión" })).toBeVisible();
  await expect(page.getByRole("img", { name: brand.logos.full.alt })).toBeVisible();
  await expect(page.getByText("$")).toHaveCount(0);
  await context.setOffline(false);
  await page.getByRole("link", { name: "Intentar de nuevo" }).click();
  await expect(page).toHaveURL(/\/portal$/);
});

test("/sw.js no se guarda en la caché del navegador", async ({ page }) => {
  const response = await page.request.get("/sw.js");
  expect(response.ok()).toBe(true);
  expect(response.headers()["cache-control"]).toBe("no-cache, no-store, must-revalidate");
  expect(response.headers()["content-type"]).toContain("application/javascript");
});
