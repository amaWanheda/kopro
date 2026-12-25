import "server-only";

import { and, eq } from "drizzle-orm";

import { residents } from "@/db/schema";

import type { Db } from "../auth/types";
import { recordSystemAudit } from "../audit";
import { openResidentDocument, PiiConfigError, PiiDecryptError, type PiiKeyring } from "../crypto/pii";
import { InvoicingError } from "./errors";

/**
 * Cédula del adquiriente de una factura, descifrada. Es el único lugar de Kopro
 * que la abre (Ley 1581): cada uso queda en `audit_log` como acción del sistema,
 * con el residente y la factura, nunca con el valor. Si falta, la factura no se
 * genera (`customer_document_missing`).
 */
export async function customerDocumentForInvoice(
  db: Db,
  target: { projectId: string; residentId: string; invoiceId: string; creditNoteId?: string },
  keyring?: PiiKeyring,
): Promise<string> {
  const [resident] = await db
    .select({ sealed: residents.documentEncrypted })
    .from(residents)
    .where(and(eq(residents.projectId, target.projectId), eq(residents.id, target.residentId)));
  if (!resident?.sealed) {
    throw new InvoicingError(
      "customer_document_missing",
      "Falta la cédula del residente: se guarda al importarlo, al editar su cédula o en su próximo ingreso al portal.",
    );
  }
  let document: string;
  try {
    document = openResidentDocument({ projectId: target.projectId, residentId: target.residentId }, resident.sealed, keyring);
  } catch (error) {
    if (error instanceof PiiConfigError || error instanceof PiiDecryptError) {
      throw new InvoicingError("customer_document_unreadable", `No se pudo leer la cédula del residente. ${error.message}`);
    }
    throw error;
  }
  await recordSystemAudit(db, {
    projectId: target.projectId,
    action: "resident.document_decrypted",
    entityType: "resident",
    entityId: target.residentId,
    after: target.creditNoteId
      ? { purpose: "credit_note", creditNoteId: target.creditNoteId, invoiceId: target.invoiceId }
      : { purpose: "invoice", invoiceId: target.invoiceId },
  });
  return document;
}
