import "server-only";

import { and, eq, sql } from "drizzle-orm";

import { type DIAN_FILE_DOCUMENT_TYPES, dianFileSequences } from "@/db/schema";

type DianFileDocumentType = (typeof DIAN_FILE_DOCUMENT_TYPES)[number];

import type { Db } from "../../auth/types";

/** Código del proveedor tecnológico en el nombre: 000 = software propio (anexo 6.5.7). */
const OWN_SOFTWARE = "000";

/**
 * Nombres del XML y del ZIP según el anexo 6.5.7-6.5.8:
 * `fv` (factura) o `nc` (nota crédito) / `z` + NIT sin DV (10 dígitos) + `000` + año (2 dígitos) + consecutivo
 * hexadecimal de 8 dígitos. Ej.: `fv09021220460002600000001.xml`.
 */
export function dianFileNames(
  issuerNit: string,
  year: number,
  sequence: number,
  documentType: DianFileDocumentType = "fv",
): { xml: string; zip: string } {
  if (!/^\d{1,10}$/.test(issuerNit)) throw new Error("NIT del emisor no válido para el nombre del archivo.");
  if (!Number.isInteger(sequence) || sequence < 1 || sequence > 0xffffffff) {
    throw new Error("El consecutivo de archivos de la DIAN está fuera de rango.");
  }
  const stem = `${issuerNit.padStart(10, "0")}${OWN_SOFTWARE}${String(year % 100).padStart(2, "0")}${sequence
    .toString(16)
    .toUpperCase()
    .padStart(8, "0")}`;
  return { xml: `${documentType}${stem}.xml`, zip: `z${stem}.zip` };
}

/**
 * Siguiente consecutivo de archivos del emisor en el año y por tipo de documento (empieza en 1 cada 1 de
 * enero). El `upsert` bloquea la fila hasta el `commit`: dos envíos a la vez no
 * reciben el mismo número. Va en una transacción corta propia: el número se
 * consume aunque el envío falle (el anexo no exige que no haya huecos).
 */
export async function nextDianFileSequence(
  tx: Db,
  issuerNit: string,
  year: number,
  documentType: DianFileDocumentType = "fv",
): Promise<number> {
  await tx
    .insert(dianFileSequences)
    .values({ issuerNit, documentType, year, lastValue: 1 })
    .onDuplicateKeyUpdate({ set: { lastValue: sql`${dianFileSequences.lastValue} + 1` } });
  const [row] = await tx
    .select({ value: dianFileSequences.lastValue })
    .from(dianFileSequences)
    .where(
      and(
        eq(dianFileSequences.issuerNit, issuerNit),
        eq(dianFileSequences.documentType, documentType),
        eq(dianFileSequences.year, year),
      ),
    );
  if (!row) throw new Error("No se pudo reservar el consecutivo de archivos de la DIAN.");
  return row.value;
}
