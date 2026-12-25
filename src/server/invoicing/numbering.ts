import "server-only";

import { and, asc, eq, is } from "drizzle-orm";
import { MySqlTransaction } from "drizzle-orm/mysql-core";

import { invoiceNumberingRanges } from "@/db/schema";

import type { Db } from "../auth/types";

import { InvoicingError } from "./errors";

export type AssignedNumber = {
  rangeId: string;
  prefix: string;
  number: number;
};

/**
 * Toma el siguiente consecutivo de la resolución vigente del proyecto el día
 * `issueDate` (`YYYY-MM-DD`, Bogotá). Debe llamarse DENTRO de la transacción que
 * crea la factura: bloquea las resoluciones del proyecto (`select … for update`)
 * hasta que esa transacción termine, y si se revierte, el consecutivo vuelve a
 * quedar libre. Así no hay números repetidos ni huecos.
 *
 * Con varias resoluciones vigentes usa la más antigua que tenga números libres.
 */
export async function assignInvoiceNumber(tx: Db, projectId: string, issueDate: string): Promise<AssignedNumber> {
  if (!is(tx, MySqlTransaction)) {
    throw new Error("assignInvoiceNumber: llámala dentro de la transacción que crea la factura.");
  }
  const ranges = await tx
    .select({
      id: invoiceNumberingRanges.id,
      prefix: invoiceNumberingRanges.prefix,
      rangeTo: invoiceNumberingRanges.rangeTo,
      validFrom: invoiceNumberingRanges.validFrom,
      validTo: invoiceNumberingRanges.validTo,
      nextNumber: invoiceNumberingRanges.nextNumber,
    })
    .from(invoiceNumberingRanges)
    .where(eq(invoiceNumberingRanges.projectId, projectId))
    .orderBy(asc(invoiceNumberingRanges.validFrom), asc(invoiceNumberingRanges.rangeFrom), asc(invoiceNumberingRanges.id))
    .for("update");

  const current = ranges.filter((r) => r.validFrom <= issueDate && issueDate <= r.validTo);
  const range = current.find((r) => r.nextNumber <= r.rangeTo);
  if (!range) {
    if (current.length > 0) {
      throw new InvoicingError("range_exhausted", "La resolución de facturación vigente agotó su rango de numeración.");
    }
    if (ranges.some((r) => r.validTo < issueDate)) {
      throw new InvoicingError("range_expired", `La resolución de facturación venció: no hay una vigente para ${issueDate}.`);
    }
    throw new InvoicingError("range_missing", `No hay una resolución de facturación vigente para ${issueDate}.`);
  }

  const number = range.nextNumber;
  await tx
    .update(invoiceNumberingRanges)
    .set({ nextNumber: number + 1 })
    .where(and(eq(invoiceNumberingRanges.id, range.id), eq(invoiceNumberingRanges.nextNumber, number)));
  return { rangeId: range.id, prefix: range.prefix, number };
}
