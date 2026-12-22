import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { expect } from "@playwright/test";

import { E2E_MAIL_DIR } from "./env";

/**
 * Enlace del último correo enviado a `to` (la app de las e2e guarda los correos
 * en E2E_MAIL_DIR). Espera a que llegue: algunos se envían después de responder.
 */
export async function linkFromLastMail(to: string, subject: RegExp): Promise<string> {
  let link = "";
  await expect
    .poll(
      async () => {
        const files = (await readdir(E2E_MAIL_DIR).catch(() => [] as string[])).sort();
        for (const file of files.reverse()) {
          const body = await readFile(path.join(E2E_MAIL_DIR, file), "utf8");
          if (!body.startsWith(`To: ${to}\n`) || !subject.test(body)) continue;
          link = /https?:\/\/\S+\/restablecer\/confirmar\?token=\S+/.exec(body)?.[0] ?? "";
          return link;
        }
        return "";
      },
      { timeout: 10_000 },
    )
    .not.toBe("");
  return link;
}
