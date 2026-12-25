import "server-only";

import { createHash } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { WRITE_ROLES } from "@/config/roles";
import { invoiceDocuments, invoiceNumberingRanges, invoices } from "@/db/schema";
import { toBogotaDay } from "@/lib/dates";

import { recordAudit } from "../audit";
import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import type { PiiKeyring } from "../crypto/pii";
import { UserError } from "../errors";
import { assertRole } from "../session";
import { inTransaction } from "../transaction";

import { alertInvoiceFailure } from "./alerts";
import { type DianConfig, DianConfigError, loadDianConfig } from "./dian-env";
import { InvoicingError } from "./errors";
import { buildInvoiceXml } from "./ubl/build";
import { loadSigningCredentials, type SigningCredentials, signInvoiceXml } from "./ubl/xades";

export type SignInvoiceOptions = {
  /** Configuración DIAN (con el certificado); por defecto, la de las variables de entorno. */
  config?: DianConfig;
  /** Datos fiscales del emisor; por defecto, los de `src/config/fiscal.ts`. */
  issuer?: unknown;
  piiKeyring?: PiiKeyring;
  /** Momento de la firma; por defecto, ahora. */
  now?: Date;
};

export type SignedInvoice = {
  invoiceId: string;
  cufe: string;
  issuedAt: Date;
  /** false si ya estaba firmada: no se volvió a firmar. */
  signed: boolean;
};

/**
 * Fecha de emisión al firmar: la DIAN exige que sea la de la firma (FAD09e), el
 * día en Colombia del instante de la firma. Contado: vence ese mismo día.
 */
export function signingDates(at: Date): { issueDate: string; dueDate: string } {
  const issueDate = toBogotaDay(at);
  return { issueDate, dueDate: issueDate };
}

export function signingCredentials(config: DianConfig | undefined): { config: DianConfig; credentials: SigningCredentials } {
  let loaded: DianConfig;
  try {
    loaded = config ?? loadDianConfig();
  } catch (error) {
    if (error instanceof DianConfigError) throw new InvoicingError("dian_config_incomplete", error.message);
    throw error;
  }
  const certificate = loaded.certificate;
  if (!certificate) {
    throw new InvoicingError("dian_config_incomplete", "Falta el certificado de firma: DIAN_CERT_P12_BASE64 y DIAN_CERT_PASSWORD.");
  }
  return { config: loaded, credentials: loadSigningCredentials(certificate.p12Base64, certificate.password) };
}

/**
 * Firma una factura en borrador, en una transacción con reintento: fija la
 * fecha y la hora de emisión (una sola vez), genera el XML con esa fecha y la
 * cédula descifrada, lo firma (XAdES-EPES), guarda el CUFE, pasa la factura a
 * `signed` y guarda el XML firmado en `invoice_documents`. Todo queda en
 * `audit_log`. Idempotente: una factura ya firmada no se vuelve a firmar.
 *
 * Si falla, no queda nada a medias (la fecha vuelve a quedar vacía) y se abre
 * una alerta `invoice_failed`. Nunca toca pagos.
 */
export async function signInvoice(
  db: Db,
  session: ProjectSession,
  invoiceId: unknown,
  options: SignInvoiceOptions = {},
): Promise<SignedInvoice> {
  assertRole(session, WRITE_ROLES);
  const id = z.uuid().parse(invoiceId);
  const { projectId } = session;
  const scope = and(eq(invoices.projectId, projectId), eq(invoices.id, id));

  const [target] = await db
    .select({ lotId: invoices.lotId, prefix: invoices.prefix, number: invoices.number })
    .from(invoices)
    .where(scope);
  if (!target) throw new UserError("La factura no existe en este proyecto.");

  try {
    const { config, credentials } = signingCredentials(options.config);
    return await inTransaction(db, async (tx) => {
      const [invoice] = await tx
        .select({
          dianStatus: invoices.dianStatus,
          cufe: invoices.cufe,
          issuedAt: invoices.issuedAt,
          validFrom: invoiceNumberingRanges.validFrom,
          validTo: invoiceNumberingRanges.validTo,
        })
        .from(invoices)
        .innerJoin(
          invoiceNumberingRanges,
          and(eq(invoiceNumberingRanges.projectId, invoices.projectId), eq(invoiceNumberingRanges.id, invoices.numberingRangeId)),
        )
        .where(scope)
        .for("update");
      if (!invoice) throw new UserError("La factura no existe en este proyecto.");
      if (invoice.dianStatus !== "draft") {
        if (!invoice.cufe || !invoice.issuedAt) throw new InvoicingError("inconsistent_data", "La factura firmada no tiene CUFE.");
        return { invoiceId: id, cufe: invoice.cufe, issuedAt: invoice.issuedAt, signed: false };
      }

      const issuedAt = options.now ?? new Date();
      const dates = signingDates(issuedAt);
      if (dates.issueDate < invoice.validFrom || dates.issueDate > invoice.validTo) {
        throw new InvoicingError("range_expired", `La resolución de la factura no está vigente el ${dates.issueDate}.`);
      }
      await tx.update(invoices).set({ issueDate: dates.issueDate, issuedAt }).where(scope);

      // El XML lee la fecha recién fijada: el CUFE se calcula con la de la firma.
      const unsigned = await buildInvoiceXml(tx, { projectId }, id, {
        config,
        issuer: options.issuer,
        piiKeyring: options.piiKeyring,
      });
      const signedXml = signInvoiceXml(unsigned.xml, credentials, issuedAt);
      const sha256 = createHash("sha256").update(signedXml, "utf8").digest("hex");

      await tx.update(invoices).set({ cufe: unsigned.cufe, dianStatus: "signed" }).where(scope);
      const documentId = crypto.randomUUID();
      await tx
        .insert(invoiceDocuments)
        .values({ id: documentId, projectId, invoiceId: id, kind: "signed_xml", content: signedXml, sha256 });
      await recordAudit(tx, session, {
        projectId,
        action: "invoice.signed",
        entityType: "invoice",
        entityId: id,
        before: { dianStatus: "draft", issueDate: null },
        after: {
          dianStatus: "signed",
          cufe: unsigned.cufe,
          issueDate: dates.issueDate,
          issuedAt: issuedAt.toISOString(),
          dueDate: dates.dueDate,
          signedXml: { documentId, sha256 },
        },
      });
      return { invoiceId: id, cufe: unsigned.cufe, issuedAt, signed: true };
    });
  } catch (error) {
    if (error instanceof InvoicingError) {
      await alertInvoiceFailure(
        db,
        { projectId, lotId: target.lotId, invoiceId: id, label: `${target.prefix}${target.number}` },
        error,
      );
    }
    throw error;
  }
}
