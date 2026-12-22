import "server-only";

import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { ConfigError } from "./auth/env";

/** Un correo transaccional. Solo texto: los enlaces van completos en el cuerpo. */
export type Mail = { to: string; subject: string; text: string };

/** Envía correos. El proveedor real está por definir: se conecta implementando esta interfaz. */
export interface Mailer {
  send(mail: Mail): Promise<void>;
}

/** En producción no hay proveedor de correo configurado. El mensaje no lleva datos personales. */
export class MailNotConfiguredError extends Error {
  constructor() {
    super(
      "No hay proveedor de correo configurado: no se puede enviar el correo. Define MAIL_TRANSPORT cuando exista un proveedor.",
    );
    this.name = "MailNotConfiguredError";
  }
}

/** Carpeta por defecto de los correos de desarrollo (ignorada por git). */
export const DEFAULT_MAIL_OUTBOX_DIR = ".mail-outbox";

/**
 * Guarda cada correo como un archivo `.eml` en una carpeta local. Solo para
 * desarrollo y pruebas: el contenido (correo, enlaces) nunca va a los logs.
 */
export function fileMailer(dir: string): Mailer {
  return {
    async send(mail) {
      await mkdir(dir, { recursive: true });
      const name = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(4).toString("hex")}.eml`;
      const file = path.join(dir, name);
      const body = [
        `To: ${mail.to}`,
        `Subject: ${mail.subject}`,
        "Content-Type: text/plain; charset=utf-8",
        "",
        mail.text,
        "",
      ].join("\n");
      await writeFile(file, body, { encoding: "utf8", mode: 0o600 });
      // Solo la ruta (sin datos personales), para encontrarlo.
      console.info(`[correo] guardado en ${file}`);
    },
  };
}

const mailEnvSchema = z.object({
  /**
   * `file`: guarda los correos en MAIL_OUTBOX_DIR (desarrollo y pruebas e2e).
   * Sin valor: `file` fuera de producción; en producción, error hasta que haya proveedor.
   */
  MAIL_TRANSPORT: z.enum(["file"]).optional().or(z.literal("").transform(() => undefined)),
  MAIL_OUTBOX_DIR: z.string().min(1).default(DEFAULT_MAIL_OUTBOX_DIR),
  NODE_ENV: z.string().optional(),
});

/** El cartero según la configuración. En producción sin proveedor, falla al enviar con un error claro. */
export function getMailer(): Mailer {
  const parsed = mailEnvSchema.safeParse(process.env);
  if (!parsed.success) throw new ConfigError("MAIL_TRANSPORT, MAIL_OUTBOX_DIR");
  const env = parsed.data;
  const transport = env.MAIL_TRANSPORT ?? (env.NODE_ENV === "production" ? undefined : "file");
  if (transport === "file") return fileMailer(path.resolve(env.MAIL_OUTBOX_DIR));
  return {
    async send() {
      throw new MailNotConfiguredError();
    },
  };
}
