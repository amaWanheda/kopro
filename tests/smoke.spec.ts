import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";

import { brand } from "../src/config/brand";
import { bogotaYear } from "../src/lib/dates";
import { BACKEND_URL } from "./support/env";
import { holdNextServerAction } from "./support/hold-action";

const RIGHTS = `© ${bogotaYear(new Date())} ${brand.copyrightHolder} Todos los derechos reservados.`;

test("la portada muestra la marca, el formulario y el pie de página", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle(`${brand.name} · ${brand.slogan}`);

  const logo = page.getByAltText(brand.logos.full.alt);
  await expect(logo).toBeVisible();
  // Visible y además cargado: un archivo roto también ocupa espacio.
  await expect
    .poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);

  await expect(page.getByRole("combobox", { name: "Proyecto" })).toBeVisible();
  for (const label of ["Manzana", "Lote", "Número de cédula"]) {
    await expect(page.getByLabel(label)).toBeVisible();
  }

  const footer = page.getByRole("contentinfo");
  await expect(footer).toContainText(RIGHTS);
  await expect(footer).toContainText(`Desarrollado por ${brand.developer}`);

  await page.getByRole("link", { name: "Ingreso administración" }).click();
  await expect(page).toHaveURL(/\/admin\/ingresar$/);
  await expect(page.getByRole("contentinfo")).toContainText(RIGHTS);
});

test("el residente ingresa desde la portada y, con sesión, vuelve a su portal", async ({ page }) => {
  const project = `Proyecto ${randomUUID()}`;
  const cedula = "1020304050";
  const seeded = await page.request.post(`${BACKEND_URL}/seed`, { data: { project, cedula } });
  expect(seeded.ok()).toBe(true);

  await page.goto("/");
  await page.getByRole("combobox", { name: "Proyecto" }).click();
  await page.getByPlaceholder("Buscar proyecto…").fill(project);
  await page.getByRole("option", { name: project }).click();
  await page.getByLabel("Manzana").fill("4");
  await page.getByLabel("Lote").fill("12");
  await page.getByLabel("Número de cédula").fill(cedula);
  await page.getByRole("button", { name: "Ingresar" }).click();

  await expect(page).toHaveURL(/\/portal$/);
  await expect(page.getByRole("heading", { name: "Manzana 4 · Lote 12" })).toBeVisible();
  // Uno en la barra lateral (escritorio) y otro en el encabezado (celular): solo se ve uno.
  const logo = page.getByAltText(brand.logos.compact.alt, { exact: true }).filter({ visible: true });
  await expect(logo).toHaveCount(1);
  await expect
    .poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  await expect(page.getByAltText(brand.logos.full.alt).filter({ visible: true })).toHaveCount(0);
  await expect(page.getByRole("contentinfo")).toContainText(RIGHTS);

  await page.goto("/");
  await expect(page).toHaveURL(/\/portal$/);

  // Cookie propia del portal: httpOnly, lax y con un token de 256 bits.
  const sessionCookie = (await page.context().cookies()).find((c) => c.name === "kopro_resident_session");
  expect(sessionCookie).toMatchObject({ httpOnly: true, sameSite: "Lax", path: "/" });
  expect(sessionCookie?.value).toMatch(/^[A-Za-z0-9_-]{43}$/);

  // La sesión del residente no abre el panel.
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/admin\/ingresar$/);

  await page.goto("/portal");
  await page.getByRole("button", { name: "Cerrar sesión" }).click();
  await expect(page.getByRole("combobox", { name: "Proyecto" })).toContainText(project);
  await expect(page).toHaveURL(/:\d+\/$/);

  // Cerrar sesión la revoca en la base: la cookie copiada antes ya no sirve.
  if (!sessionCookie) throw new Error("Falta la cookie de sesión del residente.");
  await page.context().addCookies([sessionCookie]);
  await page.goto("/portal");
  await expect(page).toHaveURL(/:\d+\/$/);
});

test("el ingreso del residente desactiva el botón al enviar y lo recupera tras un error", async ({ page }) => {
  const project = `Proyecto ${randomUUID()}`;
  const seeded = await page.request.post(`${BACKEND_URL}/seed`, { data: { project, cedula: "1020304050" } });
  expect(seeded.ok()).toBe(true);

  await page.goto("/");
  await page.getByRole("combobox", { name: "Proyecto" }).click();
  await page.getByPlaceholder("Buscar proyecto…").fill(project);
  await page.getByRole("option", { name: project }).click();
  await page.getByLabel("Manzana").fill("4");
  await page.getByLabel("Lote").fill("12");
  await page.getByLabel("Número de cédula").fill("9999999999");

  const release = await holdNextServerAction(page);
  await page.getByRole("button", { name: "Ingresar" }).click();
  const sending = page.getByRole("button", { name: "Ingresando…" });
  await expect(sending).toBeDisabled();
  release();

  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("button", { name: "Ingresar" })).toBeEnabled();
  await expect(page.getByLabel("Manzana")).toHaveValue("4");
  await expect(page.getByLabel("Lote")).toHaveValue("12");
  await expect(page.getByLabel("Número de cédula")).toHaveValue("9999999999");
  await expect(page.getByRole("combobox", { name: "Proyecto" })).toContainText(project);
});

test("/ingresar redirige a la portada", async ({ page }) => {
  await page.goto("/ingresar");
  await expect(page).toHaveURL(/:\d+\/$/);
  await expect(page.getByRole("combobox", { name: "Proyecto" })).toBeVisible();
});

test("el ingreso exige elegir el proyecto", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Manzana").fill("4");
  await page.getByLabel("Lote").fill("12");
  await page.getByLabel("Número de cédula").fill("1020304050");
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page.getByText("Elige tu proyecto de la lista.")).toBeVisible();
});

for (const path of ["/admin", "/admin/pagos", "/admin/secciones", "/admin/secciones/reservas"]) {
  test(`${path} sin sesión lleva al ingreso de administración`, async ({ page }) => {
    await page.goto(path);
    await expect(page).toHaveURL(/\/admin\/ingresar$/);
    await expect(page.getByLabel("Correo")).toBeVisible();
    await expect(page.getByLabel("Contraseña")).toBeVisible();
  });
}

test("el portal sin sesión lleva a la portada", async ({ page }) => {
  await page.goto("/portal");
  await expect(page).toHaveURL(/:\d+\/$/);
});
