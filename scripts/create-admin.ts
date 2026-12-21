import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { parseArgs } from "node:util";

import { getDb } from "@/db/client";
import { createStaffSchema, createStaffUser } from "@/server/auth/create-staff";
import { createSupabaseAdminClient } from "@/server/auth/supabase";
import { safeErrorDetail } from "@/server/errors";

const USAGE = `Uso:
  pnpm admin:create --email correo@dominio.co --name "Nombre" --role admin --project <id del proyecto>
  pnpm admin:create --email correo@dominio.co --name "Nombre" --role superadmin

Roles: superadmin (sin --project), admin, consejo, contador. La contraseña se pide aparte.`;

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
      project: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help || !values.email) {
    console.log(USAGE);
    return;
  }

  const password = await askPassword("Contraseña (mínimo 12 caracteres): ");
  if (password !== (await askPassword("Repite la contraseña: "))) {
    throw new Error("Las contraseñas no coinciden.");
  }
  const parsed = createStaffSchema.safeParse({
    email: values.email,
    name: values.name,
    role: values.role,
    projectId: values.project ?? null,
    password,
  });
  if (!parsed.success) throw new Error(parsed.error.issues.map((i) => i.message).join("\n"));

  const id = await createStaffUser({ db: getDb(), admin: createSupabaseAdminClient() }, parsed.data);
  console.log(`Usuario creado con rol ${parsed.data.role} (id ${id}).`);
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(describeError(error));
    process.exit(1);
  },
);
