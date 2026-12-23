import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { parseArgs } from "node:util";

import { getDb } from "@/db/client";
import { PASSWORD_RULE_HINT } from "@/lib/validation/password";
import { createStaffSchema, createStaffUser } from "@/server/auth/create-staff";
import { safeErrorDetail } from "@/server/errors";

import { confirmPreview } from "./lib/preview";

const USAGE = `Uso:
  pnpm admin:create --email correo@dominio.co --name "Nombre" --role admin --project <id del proyecto>
  pnpm admin:create --email correo@dominio.co --name "Nombre" --role contador --project <id 1> --project <id 2>
  pnpm admin:create --email correo@dominio.co --name "Nombre" --role superadmin
  pnpm admin:create:preview ...   (mismos argumentos, en la base de pruebas: lee .env.preview.local)

Roles: superadmin (sin --project: entra a todos), admin, consejo, contador (al menos un
--project; repítelo para darle varios proyectos, con el mismo rol en todos). La contraseña se pide aparte
(${PASSWORD_RULE_HINT}). Es para quien la escribe: a los demás invítalos desde el panel.`;

/** Pide la contraseña sin mostrarla: nunca va como argumento, quedaría en el historial. */
async function askPassword(prompt: string): Promise<string> {
  process.stdout.write(prompt);
  const muted = new Writable({ write: (_chunk, _encoding, done) => done() });
  const rl = createInterface({ input: process.stdin, output: muted, terminal: true });
  try {
    return await rl.question("");
  } finally {
    rl.close();
    process.stdout.write("\n");
  }
}

/** Los errores de la base traen la consulta y sus parámetros: se muestra solo el código. */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return "No se pudo crear el usuario.";
  if (!error.message.startsWith("Failed query")) return error.message;
  return `La base de datos rechazó la operación: ${safeErrorDetail(error)}.
Revisa que las migraciones estén aplicadas (pnpm db:migrate).`;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      email: { type: "string" },
      name: { type: "string" },
      role: { type: "string" },
      project: { type: "string", multiple: true },
      help: { type: "boolean" },
      preview: { type: "boolean", default: false },
    },
  });
  if (values.help || !values.email) {
    console.log(USAGE);
    return;
  }

  if (values.preview) await confirmPreview(`Crear el usuario ${values.email} (${values.role ?? "sin rol"})`);

  const password = await askPassword("Contraseña: ");
  if (password !== (await askPassword("Repite la contraseña: "))) {
    throw new Error("Las contraseñas no coinciden.");
  }
  const parsed = createStaffSchema.safeParse({
    email: values.email,
    name: values.name,
    role: values.role,
    projectIds: values.project ?? [],
    password,
  });
  if (!parsed.success) throw new Error(parsed.error.issues.map((i) => i.message).join("\n"));

  const id = await createStaffUser({ db: getDb() }, parsed.data);
  console.log(`Usuario creado con rol ${parsed.data.role} (id ${id}).`);
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(describeError(error));
    process.exit(1);
  },
);
