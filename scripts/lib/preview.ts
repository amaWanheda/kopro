import { createInterface } from "node:readline/promises";

import { dbTlsOptions, describeTarget, isLocalHost, parseDatabaseUrl } from "@/db/config";

/**
 * Comandos `*:preview`: leen `.env.preview.local` (ignorado por git) y actúan
 * sobre la base de pruebas remota. Muestran host y base (sin credenciales) y
 * piden escribir el nombre de la base antes de seguir.
 */
export function previewTarget(): string {
  const target = parseDatabaseUrl(process.env.DATABASE_URL);
  if (isLocalHost(target.host)) {
    throw new Error("DATABASE_URL apunta a una base local. Revisa .env.preview.local: debe ser la base de pruebas.");
  }
  // Valida DB_TLS: fuera de local el TLS es obligatorio.
  return describeTarget(target, dbTlsOptions(target.host));
}

export async function confirmPreview(action: string): Promise<void> {
  const description = previewTarget();
  const { database } = parseDatabaseUrl(process.env.DATABASE_URL);
  console.log(`${action} en la base de PRUEBAS (preview):\n${description}\n`);
  if (!process.stdin.isTTY) throw new Error("Se necesita una terminal para confirmar.");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`Escribe el nombre de la base (${database}) para continuar: `);
    if (answer.trim() !== database) throw new Error("Cancelado: no se hizo ningún cambio.");
  } finally {
    rl.close();
  }
}
