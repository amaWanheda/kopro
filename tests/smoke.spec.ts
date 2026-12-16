import { expect, test } from "@playwright/test";

test("la página de inicio carga y lleva al ingreso", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("más simple");
  await page.getByRole("link", { name: "Ingresar" }).first().click();
  await expect(page).toHaveURL(/\/ingresar$/);
});

test("el ingreso pide cédula y apartamento juntos", async ({ page }) => {
  await page.goto("/ingresar");
  await page.getByLabel("Número de cédula").fill("1020304050");
  await page.getByRole("button", { name: /Enviar código/ }).click();
  await expect(page.getByText(/número del apartamento/)).toBeVisible();
  await page.getByLabel("Número de cédula").fill("");
  await page.getByLabel("Apartamento").fill("802");
  await page.getByRole("button", { name: /Enviar código/ }).click();
  await expect(page.getByText(/Escribe tu cédula/)).toBeVisible();
});

test("el panel muestra los pagos con formato COP", async ({ page }) => {
  await page.goto("/admin/pagos");
  await expect(page.getByRole("heading", { name: "Pagos" })).toBeVisible();
  await expect(page.getByText(/\$\d{1,3}(\.\d{3})+/).filter({ visible: true }).first()).toBeVisible();
});

test("un módulo no contratado se ve bloqueado", async ({ page }) => {
  await page.goto("/admin/modulos/reservas");
  await expect(page.getByText("Disponible en el plan completo")).toBeVisible();
});

test("el portal sin sesión lleva al ingreso", async ({ page }) => {
  await page.goto("/portal");
  await expect(page).toHaveURL(/\/ingresar$/);
});
