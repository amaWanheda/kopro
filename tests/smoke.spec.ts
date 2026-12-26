import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";

import { brand } from "../src/config/brand";
import { dataPolicy } from "../src/config/data-policy";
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
  await expect(footer.getByRole("link", { name: "Política de tratamiento de datos personales" })).toBeVisible();
  // El ingreso no adelanta nada sobre la autorización.
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByText("Al continuar aceptas")).toHaveCount(0);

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

test("la política de tratamiento de datos abre sin sesión desde el pie de página", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("contentinfo").getByRole("link", { name: "Política de tratamiento de datos personales" }).click();
  await expect(page).toHaveURL(/\/tratamiento-de-datos$/);
  await expect(page.getByRole("heading", { level: 1, name: "Política de tratamiento de datos personales" })).toBeVisible();
  for (const section of dataPolicy.sections) {
    await expect(page.getByRole("heading", { level: 2, name: section.title })).toBeVisible();
  }
  const main = page.getByRole("main");
  for (const value of [brand.legalName, brand.nit, brand.contact.email]) await expect(main).toContainText(value);
  await expect(main).toContainText(`Versión ${dataPolicy.version}`);
  await expect(main).toContainText("Rige desde el 1 de enero de 2027");
  await expect(page.getByText("Borrador pendiente de aprobación")).toHaveCount(0);
  await expect(page.getByRole("contentinfo")).toContainText(RIGHTS);

  await page.getByRole("link", { name: "Volver al ingreso" }).click();
  await expect(page).toHaveURL(/:\d+\/$/);
});

test("sin sesión, la pantalla de autorización lleva al ingreso", async ({ page }) => {
  await page.goto("/autorizacion");
  await expect(page).toHaveURL(/:\d+\/$/);
  await expect(page.getByRole("combobox", { name: "Proyecto" })).toBeVisible();
});

test("el residente sin autorización la da una sola vez antes de entrar al portal", async ({ page, context }) => {
  const project = `Proyecto ${randomUUID()}`;
  const cedula = "1020304050";
  const seeded = await page.request.post(`${BACKEND_URL}/seed`, { data: { project, cedula, dataConsent: false } });
  expect(seeded.ok()).toBe(true);

  const login = async () => {
    await page.goto("/");
    await page.getByRole("combobox", { name: "Proyecto" }).click();
    await page.getByPlaceholder("Buscar proyecto…").fill(project);
    await page.getByRole("option", { name: project }).click();
    await page.getByLabel("Manzana").fill("4");
    await page.getByLabel("Lote").fill("12");
    await page.getByLabel("Número de cédula").fill(cedula);
    await page.getByRole("button", { name: "Ingresar" }).click();
  };

  await login();
  await expect(page).toHaveURL(/\/autorizacion$/);
  await expect(page.getByRole("heading", { name: "Antes de continuar" })).toBeVisible();
  const policy = page.getByRole("region", { name: "Política de tratamiento de datos personales" });
  await expect(policy.getByRole("heading", { name: dataPolicy.sections[0]?.title ?? "" })).toBeVisible();

  const checkbox = page.getByRole("checkbox", { name: /Autorizo a/ });
  await expect(checkbox).not.toBeChecked();

  // Escribir la URL del portal no lo deja entrar.
  await page.goto("/portal");
  await expect(page).toHaveURL(/\/autorizacion$/);
  await page.goto("/portal/pagos");
  await expect(page).toHaveURL(/\/autorizacion$/);
  // La portada tampoco: lo devuelve aquí, sin ciclos.
  await page.goto("/");
  await expect(page).toHaveURL(/\/autorizacion$/);

  // Sin la casilla no continúa.
  await page.getByRole("button", { name: "Continuar" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Para continuar, autoriza el tratamiento de tus datos personales." }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/autorizacion$/);

  // El enlace abre la política en otra pestaña y no marca la casilla.
  const popupPromise = context.waitForEvent("page");
  await checkbox.locator("..").getByRole("link", { name: "Política de tratamiento de datos personales" }).click();
  const popup = await popupPromise;
  await expect(popup).toHaveURL(/\/tratamiento-de-datos$/);
  await popup.close();
  await expect(checkbox).not.toBeChecked();

  await checkbox.check();
  await page.getByRole("button", { name: "Continuar" }).click();
  await expect(page).toHaveURL(/\/portal$/);
  await expect(page.getByRole("heading", { name: "Manzana 4 · Lote 12" })).toBeVisible();

  // Tras salir y volver a ingresar, va directo al portal.
  await page.getByRole("button", { name: "Cerrar sesión" }).click();
  await expect(page).toHaveURL(/:\d+\/$/);
  await login();
  await expect(page).toHaveURL(/\/portal$/);
});

test("el botón «Salir» de la autorización cierra la sesión", async ({ page }) => {
  const project = `Proyecto ${randomUUID()}`;
  const seeded = await page.request.post(`${BACKEND_URL}/seed`, {
    data: { project, cedula: "1020304050", dataConsent: false },
  });
  expect(seeded.ok()).toBe(true);
  await page.goto("/");
  await page.getByRole("combobox", { name: "Proyecto" }).click();
  await page.getByPlaceholder("Buscar proyecto…").fill(project);
  await page.getByRole("option", { name: project }).click();
  await page.getByLabel("Manzana").fill("4");
  await page.getByLabel("Lote").fill("12");
  await page.getByLabel("Número de cédula").fill("1020304050");
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/autorizacion$/);

  await page.getByRole("button", { name: "Salir" }).click();
  await expect(page).toHaveURL(/:\d+\/$/);
  await page.goto("/autorizacion");
  await expect(page).toHaveURL(/:\d+\/$/);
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
