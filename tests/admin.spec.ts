import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readSheet } from "read-excel-file/node";

import { todayInBogota } from "../src/lib/dates";
import { BACKEND_URL } from "./support/env";
import { holdNextServerAction } from "./support/hold-action";
import { linkFromLastMail } from "./support/mail";

const PASSWORD = "clave-de-prueba";

/** Crea un proyecto y un usuario propios de la prueba, e ingresa al panel. */
async function signIn(page: Page, role: string, project: string | null, extra: Record<string, unknown> = {}) {
  const email = `${randomUUID()}@demo.test`;
  const seeded = await page.request.post(`${BACKEND_URL}/seed`, {
    data: { role, project, email, password: PASSWORD, ...extra },
  });
  expect(seeded.ok()).toBe(true);
  await page.goto("/admin/ingresar");
  await page.getByLabel("Correo").fill(email);
  await page.getByLabel("Contraseña").fill(PASSWORD);
  await page.getByRole("button", { name: "Ingresar" }).click();
}

const CSV = `Manzana;Lote;Área m²;Ubicación;Estado
1;1;120,5;esquinero;vendido
1;2;98;medianero;disponible
1;2;98;medianero;disponible
1;3;;medianero;disponible
1;4;100;central;disponible
2;1;1250,25;Esquinero;Disponible
`;

async function importLots(page: Page) {
  await page.goto("/admin/lotes/importar");
  // El contenido llega tras el límite de carga (loading.tsx) y puede no estar hidratado
  // aún: se repite la elección del archivo hasta que el formulario la registra.
  const review = page.getByRole("button", { name: "Revisar archivo" });
  await expect(async () => {
    await page
      .getByLabel("Archivo de Excel (.xlsx) o CSV")
      .setInputFiles({ name: "lotes.csv", mimeType: "text/csv", buffer: Buffer.from(CSV) });
    await expect(review).toBeEnabled({ timeout: 1000 });
  }).toPass();
  await review.click();
  await expect(page.getByText("3 filas válidas de 6")).toBeVisible();
}

test("el ingreso de administración desactiva el botón al enviar y lo recupera tras un error", async ({ page }) => {
  const email = `${randomUUID()}@demo.test`;
  await page.goto("/admin/ingresar");
  await page.getByLabel("Correo").fill(email);
  await page.getByLabel("Contraseña").fill("clave-equivocada");

  const release = await holdNextServerAction(page);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page.getByRole("button", { name: "Ingresando…" })).toBeDisabled();
  release();

  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("button", { name: "Ingresar" })).toBeEnabled();
  // Se conserva lo escrito, salvo la contraseña.
  await expect(page.getByLabel("Correo")).toHaveValue(email);
  await expect(page.getByLabel("Contraseña")).toHaveValue("");
});

test("el admin entra, importa lotes y ve los totales en Inicio", async ({ page }) => {
  await signIn(page, "admin", "Proyecto de prueba");
  const totals = page.getByRole("region", { name: "Totales del proyecto" });
  await expect(totals).toContainText("Lotes sin propietario0");
  await expect(page.getByRole("contentinfo")).toContainText("Todos los derechos reservados.");

  // Con sesión, la portada lleva al panel.
  await page.goto("/");
  await expect(page).toHaveURL(/\/admin$/);

  await importLots(page);
  const errors = page.getByRole("region", { name: "Errores del archivo" });
  await expect(errors.getByRole("listitem")).toHaveCount(3);
  await expect(errors).toContainText("Fila 4La manzana 1, lote 2 está repetida");
  await expect(errors).toContainText("Fila 5Falta el área.");
  await expect(errors).toContainText("Fila 6La ubicación debe ser esquinero o medianero.");
  // La fila "vendido" no trae residente: entra como disponible y el resumen lo dice.
  await expect(page.getByText("1 lote marcado con propietario entra sin propietario")).toBeVisible();
  await page.getByRole("button", { name: "Importar 3 lotes" }).click();
  await expect(page.getByText("3 lotes importados")).toBeVisible();

  await page.getByRole("link", { name: "Inicio", exact: true }).filter({ visible: true }).click();
  await expect(totals).toContainText("Lotes sin propietario3");
  await expect(totals).toContainText("Lotes con propietario0");
  await expect(totals).toContainText("1.468,75 m²");
});

test("el admin filtra y edita lotes, y registra un residente con la cédula enmascarada", async ({
  page,
}) => {
  await signIn(page, "admin", "Proyecto de prueba");
  await expect(page).toHaveURL(/\/admin$/);
  await importLots(page);
  await page.getByRole("button", { name: "Importar 3 lotes" }).click();
  await page.getByRole("link", { name: "Ver lotes" }).click();
  await expect(page.getByText("3 resultados")).toBeVisible();
  // La importación no crea lotes vendidos sin residente.
  await page.getByLabel("Filtrar por estado").selectOption("sold");
  await expect(page.getByText("0 resultados")).toBeVisible();
  await page.getByLabel("Filtrar por estado").selectOption("");
  await page.getByLabel("Buscar lote").fill("2-1");
  await expect(page).toHaveURL(/q=2-1/);
  await page
    .getByRole("button", { name: "Editar manzana 2, lote 1" })
    .filter({ visible: true })
    .click();
  await page.getByLabel("Área en m²").fill("1.250");
  await page.getByRole("button", { name: "Guardar" }).click();
  await expect(page.locator("p[role=alert]")).toContainText("sin puntos de miles");
  await page.getByLabel("Área en m²").fill("1300");
  await page.getByRole("button", { name: "Guardar" }).click();
  await expect(page.getByText("1.300 m²").filter({ visible: true })).toBeVisible();

  await page.goto("/admin/residentes");
  await page.getByRole("button", { name: "Crear residente" }).click();
  await page.getByLabel("Nombre completo").fill("Laura Gómez");
  await page.getByLabel("Cédula").fill("1020304050");
  // El selector solo ofrece lotes sin residente.
  await page.getByRole("combobox", { name: "Lote 1", exact: true }).click();
  const lotOptions = page.getByRole("listbox").getByRole("option");
  await expect(lotOptions).toHaveText(["Manzana 1 · Lote 1", "Manzana 1 · Lote 2", "Manzana 2 · Lote 1"]);
  await page.getByPlaceholder("Buscar: 4-12, manzana 4…").fill("2-1");
  await expect(lotOptions).toHaveCount(1);
  await lotOptions.getByText("Manzana 2 · Lote 1").click();
  await page.getByRole("button", { name: "Guardar" }).click();
  await expect(page.locator("p[role=alert]")).toContainText("autorización de datos");
  await page.getByLabel("Fecha").fill("2026-12-01");
  await page.getByLabel("Medio").selectOption("paper");
  await page.getByRole("button", { name: "Guardar" }).click();
  await expect(page.getByText("Laura Gómez").filter({ visible: true })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("1020304050");
  await page.getByLabel("Buscar residente").fill("1020304050");
  await expect(page).toHaveURL(/q=4050$/);

  // La 2-1 quedó vendida y ya no se ofrece a otro residente.
  await page.getByRole("button", { name: "Crear residente" }).click();
  await page.getByRole("combobox", { name: "Lote 1", exact: true }).click();
  await expect(page.getByRole("listbox").getByRole("option")).toHaveText(["Manzana 1 · Lote 1", "Manzana 1 · Lote 2"]);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.goto("/admin/lotes?q=2-1");
  await expect(page.getByText("Con propietario").filter({ visible: true })).toBeVisible();
});

test("el admin no deja disponible un lote con residente y confirma el cambio de número", async ({ page }) => {
  await signIn(page, "admin", "Proyecto de prueba");
  await expect(page).toHaveURL(/\/admin$/);
  await importLots(page);
  await page.getByRole("button", { name: "Importar 3 lotes" }).click();
  await expect(page.getByText("3 lotes importados")).toBeVisible();

  // Laura queda en la 2-1 (pasa a vendido).
  await page.goto("/admin/residentes");
  await page.getByRole("button", { name: "Crear residente" }).click();
  await page.getByLabel("Nombre completo").fill("Laura Gómez");
  await page.getByLabel("Cédula").fill("1020304050");
  await page.getByRole("combobox", { name: "Lote 1", exact: true }).click();
  await page.getByRole("listbox").getByRole("option").getByText("Manzana 2 · Lote 1").click();
  await page.getByLabel("Fecha").fill("2026-12-01");
  await page.getByLabel("Medio").selectOption("paper");
  await page.getByRole("button", { name: "Guardar" }).click();
  await expect(page.getByText("Laura Gómez").filter({ visible: true })).toBeVisible();

  await page.goto("/admin/lotes?q=2-1");
  await page.getByRole("button", { name: "Editar manzana 2, lote 1" }).filter({ visible: true }).click();
  const dialog = page.getByRole("dialog");
  const status = dialog.getByLabel("Estado", { exact: true });

  // Con residente no pasa a disponible.
  await status.selectOption({ label: "Sin propietario" });
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(dialog.locator("p[role=alert]")).toHaveText(
    "Este lote tiene un residente asignado. Quítalo en Residentes antes de dejarlo sin propietario.",
  );

  // Cambiar el número pide confirmación, sin perder lo escrito.
  await status.selectOption({ label: "Con propietario" });
  await dialog.getByLabel("Lote", { exact: true }).fill("5");
  await dialog.getByRole("button", { name: "Guardar" }).click();
  const notice = dialog.getByRole("note", { name: "Revisa antes de guardar" });
  await expect(notice).toContainText(
    "El residente tendrá que ingresar con la manzana y el lote nuevos. Las cuotas y los pagos se conservan.",
  );
  await dialog.getByRole("button", { name: "Volver" }).click();
  await expect(notice).toBeHidden();
  await expect(dialog.getByLabel("Lote", { exact: true })).toHaveValue("5");

  // Si se cambia un campo con los avisos a la vista, hay que revisar de nuevo.
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(notice).toBeVisible();
  await dialog.getByLabel("Área en m²").fill("1300");
  await expect(notice).toBeHidden();
  await expect(dialog.getByRole("button", { name: "Guardar" })).toBeVisible();

  await dialog.getByRole("button", { name: "Guardar" }).click();
  await dialog.getByRole("button", { name: "Confirmar cambios" }).click();
  await expect(dialog).toBeHidden();
  await page.goto("/admin/lotes?q=2-5");
  await expect(page.getByRole("button", { name: "Editar manzana 2, lote 5" }).filter({ visible: true })).toBeVisible();
  await expect(page.getByText("Laura Gómez").filter({ visible: true })).toBeVisible();
});

const RESIDENTS_WITH_ERRORS = `nombre;cédula;teléfono;correo;manzana;lote
María Gómez;1020304050;3001234567;maria@correo.co;1;2
María Gómez;1020304050;3001234567;maria@correo.co;2;1
Pedro Ruiz;79000111;;;1;1
Ana Ruiz;52000222;;;1;2
Luis Díaz;80000333;;;9;9
;81000444;;;1;3
`;
const RESIDENTS = RESIDENTS_WITH_ERRORS.split("\n").slice(0, 3).join("\n");

test("el admin importa residentes: ve los errores, descarga la plantilla e importa sin errores", async ({
  page,
}) => {
  await signIn(page, "admin", "Proyecto de prueba");
  await expect(page).toHaveURL(/\/admin$/);
  await importLots(page);
  await page.getByRole("button", { name: "Importar 3 lotes" }).click();
  await expect(page.getByText("3 lotes importados")).toBeVisible();

  await page.goto("/admin/residentes");
  await page.getByRole("link", { name: "Importar" }).click();
  await expect(page).toHaveURL(/\/admin\/residentes\/importar$/);
  const template = await page.request.get("/admin/residentes/plantilla");
  expect(await readSheet(await template.body())).toEqual([
    ["Nombre", "Cédula", "Teléfono", "Correo", "Manzana", "Lote", "cuota_mes_actual", "cuota_extraordinaria_mes_actual"],
  ]);

  const file = page.getByLabel("Archivo de Excel (.xlsx) o CSV");
  await file.setInputFiles({
    name: "residentes.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(RESIDENTS_WITH_ERRORS),
  });
  await page.getByRole("button", { name: "Revisar archivo" }).click();
  const errors = page.getByRole("region", { name: "Errores del archivo" });
  await expect(errors.getByRole("listitem")).toHaveCount(3);
  await expect(errors).toContainText("Fila 5La manzana 1, lote 2 está repetido: ya aparece en la fila 2.");
  await expect(errors).toContainText("Fila 6La manzana 9, lote 9 no existe en el proyecto.");
  await expect(errors).toContainText("Fila 7Escribe el nombre completo.");
  await expect(page.getByRole("button", { name: "Importar 2 residentes" })).toBeDisabled();

  await file.setInputFiles({ name: "residentes.csv", mimeType: "text/csv", buffer: Buffer.from(RESIDENTS) });
  await page.getByRole("button", { name: "Revisar archivo" }).click();
  await expect(page.getByText("2 filas: 1 residente con 2 lotes")).toBeVisible();
  const preview = page.getByRole("region", { name: "Vista previa" });
  await expect(preview).toContainText("4050");
  await expect(preview).not.toContainText("1020304050");
  await page.getByRole("button", { name: "Importar 1 residente" }).click();
  await expect(page.getByText("1 residente importado con 2 lotes")).toBeVisible();

  await page.getByRole("link", { name: "Ver residentes" }).click();
  await expect(page.getByText("María Gómez").filter({ visible: true })).toBeVisible();
  await expect(page.getByText("Pendiente").filter({ visible: true })).toBeVisible();
  // Pasan a vendido al importar su residente.
  await page.goto("/admin/lotes?status=sold");
  await expect(page.getByText("2 resultados")).toBeVisible();
});

test("importar residentes con cuotas del mes en curso: el botón espera hasta elegir qué aplicar", async ({ page }) => {
  await signIn(page, "admin", `Proyecto ${randomUUID().slice(0, 8)}`, {
    lots: [
      { block: "1", lot: "1", status: "sold", resident: true },
      { block: "1", lot: "2", status: "available" },
      { block: "1", lot: "3", status: "available" },
    ],
  });
  await expect(page).toHaveURL(/\/admin$/);
  const month = todayInBogota().slice(0, 7);

  // El mes en curso ya tiene la ordinaria y una extraordinaria para el lote vendido.
  await page.goto("/admin/cuotas");
  const generate = async (kind: "ordinary" | "extraordinary", amount: string) => {
    await page.getByRole("button", { name: "Generar cuotas" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Tipo").selectOption(kind);
    await dialog.getByLabel("Desde", { exact: true }).selectOption(month);
    await dialog.getByLabel("Hasta", { exact: true }).selectOption(month);
    await dialog.getByLabel("Valor por lote y mes (pesos)").fill(amount);
    if (kind === "extraordinary") await dialog.getByLabel("Nota").fill("Reparación de la bomba de agua.");
    await dialog.getByRole("button", { name: "Ver vista previa" }).click();
    await dialog.getByRole("button", { name: "Generar 1 cuota" }).click();
    await dialog.getByRole("button", { name: "Listo" }).click();
  };
  await generate("ordinary", "348.000");
  await generate("extraordinary", "90.000");

  // La 1-2 decide la ordinaria en el Excel; las demás celdas van vacías: sin decidir.
  await page.goto("/admin/residentes/importar");
  await expect(page.getByText("Si dejas la celda vacía, elegirás qué aplicar antes de importar.")).toBeVisible();
  const review = page.getByRole("button", { name: "Revisar archivo" });
  await expect(async () => {
    await page.getByLabel("Archivo de Excel (.xlsx) o CSV").setInputFiles({
      name: "residentes.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(
        "nombre;cédula;manzana;lote;cuota_mes_actual;cuota_extraordinaria_mes_actual\n" +
          "María Gómez;1020304050;1;2;completa;\n" +
          "Pedro Ruiz;79000111;1;3;;\n",
      ),
    });
    await expect(review).toBeEnabled({ timeout: 1000 });
  }).toPass();
  await review.click();

  const importButton = page.getByRole("button", { name: "Importar 2 residentes" });
  const choices = page.getByRole("region", { name: "Cuotas del mes en curso" });
  const missing = page.getByTestId("fee-choices-missing");
  await expect(importButton).toBeDisabled();
  await expect(missing).toHaveText("Para importar, elige qué hacer con la cuota ordinaria de $348.000 y la extraordinaria de $90.000.");
  await expect(page.getByTestId("extra-fee-defaulted")).toHaveCount(0);

  const ordinary = choices.getByTestId("import-current-fee-choice");
  await expect(ordinary).toContainText("Se aplica a 1 lote con la celda vacía en el archivo.");
  const extra = choices.getByTestId("import-extra-fee-choice");
  await expect(extra).toContainText("Se aplica a 2 lotes con la celda vacía en el archivo.");
  await expect(choices.getByTestId("import-extra-fee-note")).toHaveText("Nota: Reparación de la bomba de agua.");
  // Ninguna opción viene marcada.
  await expect(choices.getByRole("radio", { checked: true })).toHaveCount(0);

  await ordinary.getByLabel(/Proporcional/).check();
  await expect(missing).toHaveText("Para importar, elige qué hacer con la extraordinaria de $90.000.");
  await expect(importButton).toBeDisabled();
  // El valor específico se valida contra esa cuota.
  await extra.getByLabel(/Otro monto/).check();
  await extra.getByLabel("Monto de este mes (pesos)").fill("95.000");
  await expect(missing).toContainText("el monto no puede superar $90.000");
  await expect(importButton).toBeDisabled();
  await extra.getByLabel("Monto de este mes (pesos)").fill("40.000");
  await expect(missing).toHaveCount(0);
  await expect(importButton).toBeEnabled();

  await importButton.click();
  await expect(page.getByText("2 residentes importados con 2 lotes")).toBeVisible();
  await page.goto("/admin/cuotas?kind=extraordinary");
  await page.getByRole("button", { name: /^Ver los lotes de / }).filter({ visible: true }).first().click();
  const lots = page.getByTestId("fee-group-lots").filter({ visible: true });
  await expect(lots.getByRole("link")).toHaveCount(3);
  await expect(lots.getByRole("link", { name: /Manzana 1 · Lote 3/ })).toContainText("$40.000");
});

test("el admin pasa un lote a vendido agregando su residente", async ({ page }) => {
  await signIn(page, "admin", "Proyecto de prueba");
  await expect(page).toHaveURL(/\/admin$/);
  await importLots(page);
  await page.getByRole("button", { name: "Importar 3 lotes" }).click();
  await expect(page.getByText("3 lotes importados")).toBeVisible();

  await page.goto("/admin/lotes?q=1-1");
  await page.getByRole("button", { name: "Editar manzana 1, lote 1" }).filter({ visible: true }).click();
  const dialog = page.getByRole("dialog");
  const section = dialog.getByRole("group", { name: "Residente del lote" });
  await expect(section).toHaveCount(0);

  // Al elegir "Con propietario" aparece la sección obligatoria; aquí se crea un residente nuevo.
  await dialog.getByLabel("Estado", { exact: true }).selectOption({ label: "Con propietario" });
  await expect(section).toBeVisible();
  await section.getByLabel("Crear un residente nuevo").check();
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(dialog.getByLabel("Nombre completo")).toHaveAttribute("aria-invalid", "true");
  await expect(dialog).toBeVisible();

  await dialog.getByLabel("Nombre completo").fill("Pedro Ruiz");
  await dialog.getByLabel("Cédula").fill("79000111");
  await dialog.getByLabel("Fecha").fill("2026-12-01");
  await dialog.getByLabel("Medio").selectOption("paper");
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Pedro Ruiz").filter({ visible: true })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("79000111");

  // Queda vendido con su residente, también en la exportación.
  await page.goto("/admin/lotes?status=sold");
  await expect(page.getByText("1 resultado")).toBeVisible();
  const href = await page.getByRole("link", { name: "Exportar a Excel" }).getAttribute("href");
  const exported = await page.request.get(href ?? "");
  expect(await readSheet(await exported.body())).toEqual([
    ["Manzana", "Lote", "Área m²", "Ubicación", "Estado", "Residente"],
    ["1", "1", 120.5, "Esquinero", "Con propietario", "Pedro Ruiz"],
  ]);
});

test("el superadmin crea un proyecto y lo elige; las secciones próximas se ven bloqueadas", async ({ page }) => {
  const name = `Proyecto ${randomUUID().slice(0, 8)}`;
  await signIn(page, "superadmin", null);
  await expect(page).toHaveURL(/\/admin\/proyectos$/);
  await page.getByRole("button", { name: "Crear proyecto" }).click();
  await page.getByLabel("Nombre").fill(name);
  await page.getByLabel("NIT").fill(String(Math.floor(Math.random() * 1e14) + 1e14));
  await page.getByRole("button", { name: "Guardar" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: name })).toContainText("Activo");

  await page.getByLabel("Proyecto activo").selectOption({ label: name });
  await expect(page.getByText(`Así va ${name}.`)).toBeVisible();

  await page.goto("/admin/secciones");
  const main = page.getByRole("main");
  const pqr = main.getByRole("listitem").filter({ hasText: "PQR" });
  await expect(pqr).toContainText("Próximamente");
  await expect(pqr.getByRole("link")).toHaveCount(0);
  await expect(main.getByRole("link").filter({ has: page.getByText("Pagos", { exact: true }) })).toBeVisible();
  await expect(page.getByText("Pagos en línea")).toHaveCount(0);
  // Una sección sin código: solo «Próximamente».
  await page.goto("/admin/secciones/asambleas");
  await expect(page.getByRole("main")).toContainText("Próximamente");

  // Estado de cuenta ya tiene código, pero sigue bloqueada: la app compilada nunca la abre,
  // aunque la base sea local.
  await page.goto("/admin/secciones");
  const statement = main.getByRole("listitem").filter({ has: page.getByText("Estado de cuenta", { exact: true }) });
  await expect(statement).toContainText("Próximamente");
  await expect(statement).not.toContainText("solo en local");
  await expect(statement.getByRole("link")).toHaveCount(0);
  await page.goto("/admin/estado-de-cuenta");
  await expect(page).toHaveURL(/\/admin\/secciones\/estado-de-cuenta$/);
  await expect(page.getByRole("main")).toContainText("Próximamente");
  await page.goto(`/admin/estado-de-cuenta/${randomUUID()}`);
  await expect(page).toHaveURL(/\/admin\/secciones\/estado-de-cuenta$/);
  expect((await page.request.get(`/admin/estado-de-cuenta/${randomUUID()}/descargar`)).status()).toBe(404);

  // Paz y salvo también tiene código y sigue bloqueada.
  await page.goto("/admin/secciones");
  const peace = main.getByRole("listitem").filter({ has: page.getByText("Paz y salvo", { exact: true }) });
  await expect(peace).toContainText("Próximamente");
  await expect(peace).not.toContainText("solo en local");
  await expect(peace.getByRole("link")).toHaveCount(0);
  await page.goto("/admin/paz-y-salvo");
  await expect(page).toHaveURL(/\/admin\/secciones\/paz-y-salvo$/);
  await expect(page.getByRole("main")).toContainText("Próximamente");
  await page.goto(`/admin/paz-y-salvo/${randomUUID()}`);
  await expect(page).toHaveURL(/\/admin\/secciones\/paz-y-salvo$/);
  expect((await page.request.get(`/admin/paz-y-salvo/certificados/${randomUUID()}/descargar`)).status()).toBe(404);

  // Reservas también tiene código y sigue bloqueada, con su ruta de zonas.
  await page.goto("/admin/secciones");
  const reservations = main.getByRole("listitem").filter({ has: page.getByText("Reservas", { exact: true }) });
  await expect(reservations).toContainText("Próximamente");
  await expect(reservations).not.toContainText("solo en local");
  await expect(reservations.getByRole("link")).toHaveCount(0);
  for (const path of ["/admin/reservas", "/admin/reservas/zonas", `/admin/reservas?zone=${randomUUID()}&day=2026-12-19`]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/admin\/secciones\/reservas$/);
    await expect(page.getByRole("main")).toContainText("Próximamente");
  }

  // PQR también tiene código y sigue bloqueada: sin enlace, sin resumen en el inicio y con las rutas cerradas.
  await page.goto("/admin/secciones");
  await expect(pqr).not.toContainText("solo en local");
  for (const path of ["/admin/pqr", `/admin/pqr/${randomUUID()}`, "/admin/pqr?overdue=1"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/admin\/secciones\/pqr$/);
    await expect(page.getByRole("main")).toContainText("Próximamente");
  }
  expect((await page.request.get(`/admin/pqr/${randomUUID()}/fotos/${randomUUID()}`)).status()).toBe(404);
  await page.goto("/admin");
  await expect(page.getByTestId("home-pqr")).toHaveCount(0);

  // Circulares también tiene código y sigue bloqueada: sin enlace y con las rutas y el PDF cerrados.
  await page.goto("/admin/secciones");
  const circulars = main.getByRole("listitem").filter({ has: page.getByText("Circulares", { exact: true }) });
  await expect(circulars).toContainText("Próximamente");
  await expect(circulars).not.toContainText("solo en local");
  await expect(circulars.getByRole("link")).toHaveCount(0);
  for (const path of ["/admin/circulares", "/admin/circulares/nueva", `/admin/circulares/${randomUUID()}`, "/admin/circulares?status=draft"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/admin\/secciones\/circulares$/);
    await expect(page.getByRole("main")).toContainText("Próximamente");
  }
  expect((await page.request.get(`/admin/circulares/${randomUUID()}/adjunto`)).status()).toBe(404);
  expect((await page.request.post(`/admin/circulares/${randomUUID()}/adjunto`, { data: "%PDF-1.4\n%%EOF\n" })).status()).toBe(404);

  // Mantenimiento también tiene código y sigue bloqueada: sin enlace, sin resumen en el inicio y con las rutas y fotos cerradas.
  await page.goto("/admin/secciones");
  const maintenance = main.getByRole("listitem").filter({ has: page.getByText("Mantenimiento", { exact: true }) });
  await expect(maintenance).toContainText("Próximamente");
  await expect(maintenance).not.toContainText("solo en local");
  await expect(maintenance.getByRole("link")).toHaveCount(0);
  for (const path of [
    "/admin/mantenimiento",
    "/admin/mantenimiento/nueva",
    `/admin/mantenimiento/nueva?pqr=${randomUUID()}`,
    `/admin/mantenimiento/${randomUUID()}`,
    "/admin/mantenimiento/planes",
    "/admin/mantenimiento?overdue=1",
  ]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/admin\/secciones\/mantenimiento$/);
    await expect(page.getByRole("main")).toContainText("Próximamente");
  }
  expect((await page.request.get(`/admin/mantenimiento/${randomUUID()}/fotos/${randomUUID()}`)).status()).toBe(404);
  await page.goto("/admin");
  await expect(page.getByTestId("home-maintenance")).toHaveCount(0);

  // Portería también tiene código y sigue bloqueada: sin enlace y con la ruta directa y el historial cerrados.
  await page.goto("/admin/secciones");
  const gate = main.getByRole("listitem").filter({ has: page.getByText("Portería", { exact: true }) });
  await expect(gate).toContainText("Próximamente");
  await expect(gate).not.toContainText("solo en local");
  await expect(gate.getByRole("link")).toHaveCount(0);
  for (const path of ["/admin/porteria", "/admin/porteria?q=4-12", "/admin/porteria/historial", "/admin/secciones/porteria"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/admin\/secciones\/porteria$/);
    await expect(page.getByRole("main")).toContainText("Próximamente");
  }

  await page.goto("/admin/secciones/cuotas");
  await expect(page).toHaveURL(/\/admin\/cuotas$/);
  await page.goto("/admin/pagos");
  await expect(page).toHaveURL(/\/admin\/pagos\?from=\d{4}-\d{2}-01&to=\d{4}-\d{2}-\d{2}$/);
});

test("el selector de proyecto muestra siempre el proyecto activo al cambiar de ida y vuelta", async ({ page }) => {
  const projectA = `Ida ${randomUUID().slice(0, 8)}`;
  const projectB = `Vuelta ${randomUUID().slice(0, 8)}`;
  for (const project of [projectA, projectB]) {
    expect((await page.request.post(`${BACKEND_URL}/seed`, { data: { project } })).ok()).toBe(true);
  }
  await signIn(page, "superadmin", null);
  await expect(page).toHaveURL(/\/admin\/proyectos$/);

  const switcher = page.getByLabel("Proyecto activo");
  const selected = switcher.locator("option:checked");
  // Sin recargar: el selector y el contenido coinciden en cada cambio.
  for (const project of [projectA, projectB, projectA]) {
    await switcher.selectOption({ label: project });
    await expect(page.getByText(`Así va ${project}.`)).toBeVisible();
    await expect(selected).toHaveText(project);
    await expect(switcher).toBeEnabled();
  }

  // Mientras cambia: desactivado y cargando, ya con el proyecto elegido.
  const release = await holdNextServerAction(page);
  await switcher.selectOption({ label: projectB });
  await expect(switcher).toBeDisabled();
  await expect(page.getByText("Cambiando de proyecto…")).toBeVisible();
  await expect(selected).toHaveText(projectB);
  release();
  await expect(page.getByText(`Así va ${projectB}.`)).toBeVisible();
  await expect(selected).toHaveText(projectB);
  await expect(switcher).toBeEnabled();
  await page.unrouteAll({ behavior: "wait" });

  // Si el cambio falla, vuelve al proyecto anterior y lo avisa.
  await page.route("**/*", (route) =>
    route.request().method() === "POST" && route.request().headers()["next-action"] ? route.abort() : route.continue(),
  );
  await switcher.selectOption({ label: projectA });
  await expect(page.getByRole("alert").filter({ hasText: "No se pudo cambiar de proyecto" })).toBeVisible();
  await expect(selected).toHaveText(projectB);
  await expect(switcher).toBeEnabled();
  await expect(page.getByText(`Así va ${projectB}.`)).toBeVisible();
});

test("el superadmin invita un usuario y lo desactiva", async ({ page }) => {
  const noraName = `Nora ${randomUUID().slice(0, 8)}`;
  // El proyecto se siembra con otro usuario: el superadmin no pertenece a uno.
  const project = `Proyecto ${randomUUID()}`;
  const seeded = await page.request.post(`${BACKEND_URL}/seed`, {
    data: { role: "admin", project, email: `${randomUUID()}@demo.test`, password: PASSWORD },
  });
  expect(seeded.ok()).toBe(true);
  await signIn(page, "superadmin", null);
  await expect(page).toHaveURL(/\/admin\/proyectos$/);
  await page.getByLabel("Proyecto activo").selectOption({ label: project });
  await expect(page.getByText(`Así va ${project}.`)).toBeVisible();

  await page.goto("/admin/usuarios");
  await page.getByRole("button", { name: "Invitar usuario" }).click();
  const invite = page.getByRole("dialog");
  await invite.getByLabel("Nombre").fill(noraName);
  await invite.getByLabel("Correo").fill(`${randomUUID()}@demo.test`);
  await invite.getByLabel("Rol").selectOption("contador");
  await invite.getByRole("checkbox", { name: project }).check();
  await invite.getByRole("button", { name: "Enviar invitación" }).click();
  await expect(invite).toBeHidden();
  // Tabla en escritorio, tarjetas en móvil.
  const nora = page.locator("tr, li").filter({ hasText: noraName }).filter({ visible: true });
  await expect(nora).toContainText("Contaduría");

  await nora.getByRole("button", { name: `Editar a ${noraName}` }).click();
  const edit = page.getByRole("dialog");
  await edit.getByLabel("Estado").selectOption("false");
  await edit.getByRole("button", { name: "Guardar" }).click();
  await expect(edit).toBeHidden();
  await expect(nora).toContainText("Desactivado");
});

test("un admin no puede entrar en Usuarios", async ({ page }) => {
  await signIn(page, "admin", "Proyecto de prueba");
  await expect(page).toHaveURL(/\/admin$/);
  await page.goto("/admin/usuarios");
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "No tienes permiso para ver esta página" })).toBeVisible();
  // Sin detalles internos ni la lista de usuarios.
  await expect(main).not.toContainText("ForbiddenError");
  await expect(main).not.toContainText("Invitar usuario");
  await main.getByRole("link", { name: "Volver al inicio" }).click();
  await expect(page).toHaveURL(/\/admin$/);
});

for (const [role, exportStatus] of [["contador", 200], ["consejo", 403]] as const) {
  test(`${role} solo lee y la exportación responde ${exportStatus}`, async ({ page }) => {
    await signIn(page, role, "Proyecto de prueba");
    await expect(page).toHaveURL(/\/admin$/);
    await page.goto("/admin/lotes");
    await expect(page.getByRole("heading", { name: "Lotes" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Crear lote" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Exportar a Excel" })).toHaveCount(
      exportStatus === 200 ? 1 : 0,
    );
    expect((await page.request.get("/admin/lotes/exportar")).status()).toBe(exportStatus);
    await page.goto("/admin/proyectos");
    await expect(page).toHaveURL(/\/admin$/);
  });
}

test("la tasa de mora es 1,5 × IBC; el admin edita los parámetros y registra el IBC; el consejo solo lo ve", async ({
  page,
  browser,
}) => {
  // La tasa del mes sale del IBC del mes en curso; no depende del orden de las pruebas.
  const currentMonth = `${todayInBogota().slice(0, 7)}-01`;
  await signIn(page, "admin", `Proyecto ${randomUUID()}`, { ibc: { [currentMonth]: "17.5" } });
  await expect(page).toHaveURL(/\/admin$/);
  await page.goto("/admin/mora");
  // Si otra prueba ya registró el IBC del mes, se respeta (nunca se sobrescribe): solo se exige la regla.
  await expect(page.getByTestId("late-rate")).toContainText("% EA");
  await expect(page.getByTestId("late-rate")).toContainText("1,5 × IBC de");

  await page.getByRole("button", { name: "Editar" }).click();
  const settings = page.getByRole("dialog");
  await expect(settings.getByLabel("Tasa de mora (% efectivo anual)")).toHaveCount(0);
  await settings.getByLabel("Abono mínimo en línea (pesos)").fill("50.000");
  await settings.getByRole("button", { name: "Guardar" }).click();
  await expect(settings).toBeHidden();
  await expect(page.getByText("$50.000")).toBeVisible();

  // Un mes viejo, para no tocar el IBC que usan las pruebas del portal (la tabla es nacional).
  await page.getByRole("button", { name: "Registrar IBC" }).click();
  const ibc = page.getByRole("dialog");
  await ibc.getByLabel("Mes").fill("2019-05");
  await ibc.getByLabel("IBC (% efectivo anual)").fill("19,34");
  await ibc.getByRole("button", { name: "Guardar" }).click();
  await expect(ibc).toBeHidden();
  const row = page.getByRole("row", { name: /Mayo de 2019/ });
  await expect(row).toContainText("19,34 %");
  await expect(row).toContainText("29,01 %");
  await expect(row).toContainText("Manual");

  const other = await browser.newPage();
  await signIn(other, "consejo", `Proyecto ${randomUUID()}`);
  await expect(other).toHaveURL(/\/admin$/);
  await other.goto("/admin/mora");
  await expect(other.getByRole("row", { name: /Mayo de 2019/ })).toBeVisible();
  await expect(other.getByRole("button", { name: "Editar" })).toHaveCount(0);
  await expect(other.getByRole("button", { name: "Registrar IBC" })).toHaveCount(0);
  await other.close();
});

test("el invitado crea su contraseña con el enlace (una sola vez) y queda fuera al desactivarlo", async ({
  page,
  browser,
}) => {
  const olgaName = `Olga ${randomUUID().slice(0, 8)}`;
  const project = `Proyecto ${randomUUID()}`;
  await page.request.post(`${BACKEND_URL}/seed`, {
    data: { role: "admin", project, email: `${randomUUID()}@demo.test`, password: PASSWORD },
  });
  await signIn(page, "superadmin", null);
  await page.getByLabel("Proyecto activo").selectOption({ label: project });
  await expect(page.getByText(`Así va ${project}.`)).toBeVisible();

  const email = `${randomUUID()}@demo.test`;
  await page.goto("/admin/usuarios");
  await page.getByRole("button", { name: "Invitar usuario" }).click();
  const invite = page.getByRole("dialog");
  await invite.getByLabel("Nombre").fill(olgaName);
  await invite.getByLabel("Correo").fill(email);
  await invite.getByLabel("Rol").selectOption("contador");
  await invite.getByRole("checkbox", { name: project }).check();
  await invite.getByRole("button", { name: "Enviar invitación" }).click();
  await expect(invite).toBeHidden();
  const olga = page.locator("tr, li").filter({ hasText: olgaName }).filter({ visible: true });
  await expect(olga).toContainText("Invitado");

  // Olga, en su propio navegador, abre el enlace del correo.
  const link = await linkFromLastMail(email, /Subject: Te invitaron/);
  const olgaContext = await browser.newContext();
  const olgaPage = await olgaContext.newPage();
  await olgaPage.goto(link);
  await expect(olgaPage).toHaveURL(/\/restablecer$/);
  await expect(olgaPage.getByRole("heading", { name: "Crea tu contraseña" })).toBeVisible();
  await olgaPage.getByLabel("Nueva contraseña").fill("olga-clave-2027");
  await olgaPage.getByLabel("Repite la contraseña").fill("olga-clave-2027");
  await olgaPage.getByRole("button", { name: "Guardar contraseña" }).click();
  await expect(olgaPage).toHaveURL(/\/admin$/);

  // El enlace ya no sirve.
  await olgaPage.goto(link);
  await expect(olgaPage.getByRole("heading", { name: "Enlace no válido" })).toBeVisible();

  await page.reload();
  await expect(olga).toContainText("Activo");
  await olga.getByRole("button", { name: `Editar a ${olgaName}` }).click();
  const edit = page.getByRole("dialog");
  await edit.getByLabel("Estado").selectOption("false");
  await edit.getByRole("button", { name: "Guardar" }).click();
  await expect(edit).toBeHidden();

  // Su sesión se cierra en la siguiente petición y ya no puede ingresar.
  await olgaPage.goto("/admin");
  await expect(olgaPage).toHaveURL(/\/admin\/ingresar/);
  await olgaPage.getByLabel("Correo").fill(email);
  await olgaPage.getByLabel("Contraseña").fill("olga-clave-2027");
  await olgaPage.getByRole("button", { name: "Ingresar" }).click();
  await expect(olgaPage.getByRole("main").getByRole("alert")).toContainText("No pudimos completar el ingreso");
  await olgaContext.close();
});

test("el superadmin invita a un contador con dos proyectos y el contador cambia entre ellos", async ({
  page,
  browser,
}) => {
  const piaName = `Pía ${randomUUID().slice(0, 8)}`;
  const projectA = `Proyecto A ${randomUUID()}`;
  const projectB = `Proyecto B ${randomUUID()}`;
  for (const project of [projectA, projectB]) {
    const seeded = await page.request.post(`${BACKEND_URL}/seed`, {
      data: { role: "admin", project, email: `${randomUUID()}@demo.test`, password: PASSWORD },
    });
    expect(seeded.ok()).toBe(true);
  }
  await signIn(page, "superadmin", null);
  await page.getByLabel("Proyecto activo").selectOption({ label: projectA });
  await expect(page.getByText(`Así va ${projectA}.`)).toBeVisible();

  const email = `${randomUUID()}@demo.test`;
  await page.goto("/admin/usuarios");
  await page.getByRole("button", { name: "Invitar usuario" }).click();
  const invite = page.getByRole("dialog");
  await invite.getByLabel("Nombre").fill(piaName);
  await invite.getByLabel("Correo").fill(email);
  await invite.getByLabel("Rol").selectOption("contador");
  // Sin proyecto no se puede invitar a un contador.
  await invite.getByRole("button", { name: "Enviar invitación" }).click();
  await expect(invite.getByRole("alert")).toContainText("Elige al menos un proyecto.");
  await invite.getByRole("checkbox", { name: projectA }).check();
  await invite.getByRole("checkbox", { name: projectB }).check();
  await invite.getByRole("button", { name: "Enviar invitación" }).click();
  await expect(invite).toBeHidden();
  const pia = page.locator("tr, li").filter({ hasText: piaName }).filter({ visible: true });
  await expect(pia).toContainText(projectA);
  await expect(pia).toContainText(projectB);

  // Pía crea su contraseña y, con dos proyectos, elige en cuál entrar.
  const piaContext = await browser.newContext();
  const piaPage = await piaContext.newPage();
  await piaPage.goto(await linkFromLastMail(email, /Subject: Te invitaron/));
  await piaPage.getByLabel("Nueva contraseña").fill("pia-clave-2027");
  await piaPage.getByLabel("Repite la contraseña").fill("pia-clave-2027");
  await piaPage.getByRole("button", { name: "Guardar contraseña" }).click();
  await expect(piaPage).toHaveURL(/\/admin$/);
  await expect(piaPage.getByRole("heading", { name: "Elige un proyecto" })).toBeVisible();
  await piaPage.getByRole("button", { name: `Entrar a ${projectA}` }).click();
  await expect(piaPage.getByText(`Así va ${projectA}.`)).toBeVisible();

  // El selector lista solo sus dos proyectos.
  const switcher = piaPage.getByLabel("Proyecto activo");
  await expect(switcher.locator("option:not([disabled])")).toHaveText([projectA, projectB]);
  await switcher.selectOption({ label: projectB });
  await expect(piaPage.getByText(`Así va ${projectB}.`)).toBeVisible();

  // Al volver a entrar, queda en el último que eligió.
  await piaPage.getByRole("button", { name: "Cerrar sesión" }).click();
  await piaPage.getByLabel("Correo").fill(email);
  // La página de crear contraseña sigue oculta en el DOM (Activity): solo el campo exacto.
  await piaPage.getByLabel("Contraseña", { exact: true }).fill("pia-clave-2027");
  await piaPage.getByRole("button", { name: "Ingresar" }).click();
  await expect(piaPage.getByText(`Así va ${projectB}.`)).toBeVisible();
  await piaContext.close();
});

test("olvidé mi contraseña: el enlace del correo la cambia y cierra la sesión abierta en otro navegador", async ({
  page,
  browser,
}) => {
  const email = `${randomUUID()}@demo.test`;
  await page.request.post(`${BACKEND_URL}/seed`, {
    data: { role: "admin", project: `Proyecto ${randomUUID()}`, email, password: PASSWORD },
  });
  // Una sesión abierta en otro navegador.
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await otherPage.goto("/admin/ingresar");
  await otherPage.getByLabel("Correo").fill(email);
  await otherPage.getByLabel("Contraseña").fill(PASSWORD);
  await otherPage.getByRole("button", { name: "Ingresar" }).click();
  await expect(otherPage).toHaveURL(/\/admin$/);

  await page.goto("/admin/ingresar/olvide");
  await page.getByLabel("Correo").fill(email);
  await page.getByRole("button", { name: "Enviar enlace" }).click();
  await expect(page.getByRole("status")).toContainText("Si el correo está registrado");
  await page.goto(await linkFromLastMail(email, /Subject: Restablece/));
  await page.getByLabel("Nueva contraseña").fill("clave-nueva-2027");
  await page.getByLabel("Repite la contraseña").fill("clave-nueva-2027");
  await page.getByRole("button", { name: "Guardar contraseña" }).click();
  await expect(page).toHaveURL(/\/admin$/);

  await otherPage.goto("/admin/pagos");
  await expect(otherPage).toHaveURL(/\/admin\/ingresar/);
  await other.close();

  // Cerrar sesión y volver a entrar con la nueva.
  await page.getByRole("button", { name: "Cerrar sesión" }).click();
  await expect(page).toHaveURL(/\/admin\/ingresar$/);
  await page.getByLabel("Correo").fill(email);
  await page.getByLabel("Contraseña", { exact: true }).fill("clave-nueva-2027");
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/admin$/);
});

test("Mi cuenta: cambia la contraseña pidiendo la actual", async ({ page }) => {
  await signIn(page, "consejo", "Proyecto de prueba");
  await expect(page).toHaveURL(/\/admin$/);
  await page.goto("/admin/cuenta");
  await page.getByLabel("Contraseña actual").fill("no-es-la-actual-1");
  await page.getByLabel("Nueva contraseña", { exact: true }).fill("consejo-clave-2027");
  await page.getByLabel("Repite la nueva contraseña").fill("consejo-clave-2027");
  await page.getByRole("button", { name: "Cambiar contraseña" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("La contraseña actual no es correcta");
  await page.getByLabel("Contraseña actual").fill(PASSWORD);
  await page.getByRole("button", { name: "Cambiar contraseña" }).click();
  await expect(page.getByRole("status")).toBeVisible();
  // La sesión actual sigue abierta.
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/admin$/);
});

test("el admin vende un lote buscando a su residente y le asigna otro lote buscándolo desde Residentes", async ({
  page,
}) => {
  await signIn(page, "admin", "Proyecto de prueba");
  await expect(page).toHaveURL(/\/admin$/);
  await importLots(page);
  await page.getByRole("button", { name: "Importar 3 lotes" }).click();
  await expect(page.getByText("3 lotes importados")).toBeVisible();

  // Laura en la 2-1, buscando el lote por "2 1".
  await page.goto("/admin/residentes");
  await page.getByRole("button", { name: "Crear residente" }).click();
  await page.getByLabel("Nombre completo").fill("Laura Gómez Ríos");
  await page.getByLabel("Cédula").fill("1020304050");
  await page.getByRole("combobox", { name: "Lote 1", exact: true }).click();
  await page.getByPlaceholder("Buscar: 4-12, manzana 4…").fill("2 1");
  const lotOptions = page.getByRole("listbox").getByRole("option");
  await expect(lotOptions).toHaveText(["Manzana 2 · Lote 1"]);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("combobox", { name: "Lote 1", exact: true })).toHaveText("Manzana 2 · Lote 1");
  await page.getByLabel("Fecha").fill("2026-12-01");
  await page.getByLabel("Medio").selectOption("paper");
  await page.getByRole("button", { name: "Guardar" }).click();
  await expect(page.getByText("Laura Gómez Ríos").filter({ visible: true })).toBeVisible();

  // Vender la 1-1 buscando a Laura por su nombre sin tildes y en otro orden.
  await page.goto("/admin/lotes?q=1-1");
  await page.getByRole("button", { name: "Editar manzana 1, lote 1" }).filter({ visible: true }).click();
  const dialog = page.getByRole("dialog", { name: "Editar lote" });
  await dialog.getByLabel("Estado", { exact: true }).selectOption({ label: "Con propietario" });
  await expect(dialog.getByLabel("Elegir un residente existente")).toBeChecked();
  const residentBox = dialog.getByRole("combobox", { name: "Residente", exact: true });
  await residentBox.click();
  const search = page.getByPlaceholder("Nombre o últimos 4 dígitos de la cédula");
  await search.fill("zzz");
  await expect(page.getByText("No hay residentes con esa búsqueda.")).toBeVisible();
  await search.fill("rios laura");
  const option = page.getByRole("listbox").getByRole("option");
  await expect(option).toHaveCount(1);
  // Nombre, últimos 4 dígitos y sus lotes, para distinguir homónimos; nunca la cédula completa.
  await expect(option).toContainText("Laura Gómez Ríos");
  await expect(option).toContainText("CC •••• 4050 · Lotes 2-1");
  await option.click();
  await expect(residentBox).toHaveText("Laura Gómez Ríos · CC •••• 4050");
  await expect(page.locator("body")).not.toContainText("1020304050");
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Laura Gómez Ríos").filter({ visible: true })).toBeVisible();

  // Desde Residentes, agregarle la 1-2 buscándola por "1-2".
  await page.goto("/admin/residentes");
  await page.getByRole("button", { name: "Editar a Laura Gómez Ríos" }).filter({ visible: true }).click();
  await page.getByRole("button", { name: "Agregar otro lote" }).click();
  await page.getByRole("combobox", { name: "Lote 3", exact: true }).click();
  await page.getByPlaceholder("Buscar: 4-12, manzana 4…").fill("1-2");
  await expect(lotOptions).toHaveText(["Manzana 1 · Lote 2"]);
  await lotOptions.click();
  await page.getByRole("button", { name: "Guardar" }).click();
  await expect(page.getByRole("dialog", { name: "Editar residente" })).toBeHidden();

  await page.goto("/admin/lotes?status=sold");
  await expect(page.getByText("3 resultados")).toBeVisible();
});
