import type { Page } from "@playwright/test";

/**
 * Retiene la próxima server action hasta llamar a la función devuelta: así se ve
 * el estado de envío sin depender de lo que tarde el servidor.
 */
export async function holdNextServerAction(page: Page): Promise<() => void> {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (request.method() === "POST" && request.headers()["next-action"]) await gate;
    await route.continue();
  });
  return release;
}
