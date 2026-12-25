import "server-only";

import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";

import { parseInvoiceIssuer } from "@/config/fiscal";
import { invoiceLines, invoiceNumberingRanges, invoices, lots, residents } from "@/db/schema";
import { TIME_ZONE } from "@/lib/dates";

import type { Db } from "../../auth/types";
import type { PiiKeyring } from "../../crypto/pii";
import { customerDocumentForInvoice } from "../customer-document";
import { DianConfig, DianConfigError, loadDianConfig } from "../dian-env";
import { InvoicingError } from "../errors";

import { ITEM_CODES, PAYMENT_FORM, PAYMENT_MEANS } from "./codes";
import { renderInvoiceXml, type UblInvoice } from "./render";

export type BuildInvoiceXmlOptions = {
  /** Configuración DIAN; por defecto, la de las variables de entorno. */
  config?: DianConfig;
  /** Datos fiscales del emisor; por defecto, los de `src/config/fiscal.ts`. */
  issuer?: unknown;
  /** Llaves de la cédula cifrada; por defecto, PII_ENCRYPTION_KEY. */
  piiKeyring?: PiiKeyring;
};

/** Adquiriente persona natural con cédula (tabla 13.2.1, código 13): sin ceros a la izquierda (FAK21). */
const customerSchema = z.object({
  documentNumber: z.string().regex(/^[1-9]\d{2,14}$/, "El número de documento del adquiriente no es válido."),
  name: z.string().trim().min(1, "Falta el nombre del adquiriente.").max(450, "El nombre del adquiriente es demasiado largo."),
});

const timeFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** Hora en Colombia con su zona (`America/Bogota` no tiene horario de verano): `08:00:00-05:00`. */
export function bogotaIssueTime(date: Date): string {
  return `${timeFormatter.format(date)}-05:00`;
}

function loadConfig(config: DianConfig | undefined): DianConfig {
  if (config) return config;
  try {
    return loadDianConfig();
  } catch (error) {
    if (error instanceof DianConfigError) throw new InvoicingError("dian_config_incomplete", error.message);
    throw error;
  }
}

/**
 * XML UBL 2.1 de la factura de un pago (Anexo Técnico 1.9) y su CUFE. Lee la
 * factura y sus líneas del proyecto `scope.projectId` (nunca de otro), valida los
 * datos fiscales y el adquiriente (su cédula se descifra aquí y el uso queda en
 * `audit_log`), y no guarda nada más. Toma la fecha y la hora de emisión que se
 * fijaron al firmar (`signInvoice`): sin ellas no hay XML. Forma de pago:
 * contado, con vencimiento el día de emisión; medio: PSE (transferencia débito
 * bancaria).
 */
export async function buildInvoiceXml(
  db: Db,
  scope: { projectId: string },
  invoiceId: string,
  options: BuildInvoiceXmlOptions = {},
): Promise<UblInvoice> {
  const { projectId } = scope;
  const parsedIssuer = options.issuer === undefined ? parseInvoiceIssuer() : parseInvoiceIssuer(options.issuer);
  if (!parsedIssuer.ok) {
    throw new InvoicingError("issuer_incomplete", `Datos fiscales del emisor incompletos: ${parsedIssuer.problems.join(" ")}`);
  }
  const config = loadConfig(options.config);

  const [invoice] = await db
    .select({
      id: invoices.id,
      lotId: invoices.lotId,
      residentId: invoices.residentId,
      prefix: invoices.prefix,
      number: invoices.number,
      issueDate: invoices.issueDate,
      issuedAt: invoices.issuedAt,
      subtotal: invoices.subtotal,
      vat: invoices.vat,
      total: invoices.total,
      resolutionNumber: invoiceNumberingRanges.resolutionNumber,
      rangePrefix: invoiceNumberingRanges.prefix,
      rangeFrom: invoiceNumberingRanges.rangeFrom,
      rangeTo: invoiceNumberingRanges.rangeTo,
      validFrom: invoiceNumberingRanges.validFrom,
      validTo: invoiceNumberingRanges.validTo,
      blockNumber: lots.blockNumber,
      lotNumber: lots.lotNumber,
      customerName: residents.fullName,
    })
    .from(invoices)
    .innerJoin(
      invoiceNumberingRanges,
      and(eq(invoiceNumberingRanges.projectId, invoices.projectId), eq(invoiceNumberingRanges.id, invoices.numberingRangeId)),
    )
    .innerJoin(lots, and(eq(lots.projectId, invoices.projectId), eq(lots.id, invoices.lotId)))
    .innerJoin(residents, and(eq(residents.projectId, invoices.projectId), eq(residents.id, invoices.residentId)))
    .where(and(eq(invoices.projectId, projectId), eq(invoices.id, invoiceId)));
  if (!invoice) throw new InvoicingError("inconsistent_data", "La factura no existe en este proyecto.");

  const lines = await db
    .select({
      concept: invoiceLines.concept,
      description: invoiceLines.description,
      base: invoiceLines.base,
      vat: invoiceLines.vat,
      total: invoiceLines.total,
      vatRatePct: invoiceLines.vatRatePct,
    })
    .from(invoiceLines)
    .where(and(eq(invoiceLines.projectId, projectId), eq(invoiceLines.invoiceId, invoiceId)))
    .orderBy(asc(invoiceLines.lineNumber));
  const sum = (pick: (l: (typeof lines)[number]) => number) => lines.reduce((acc, l) => acc + pick(l), 0);
  if (
    lines.length === 0 ||
    sum((l) => l.base) !== invoice.subtotal ||
    sum((l) => l.vat) !== invoice.vat ||
    sum((l) => l.total) !== invoice.total
  ) {
    throw new InvoicingError("inconsistent_data", "Los totales de la factura no cuadran con sus líneas.");
  }

  if (invoice.issueDate === null || invoice.issuedAt === null) {
    throw new InvoicingError("inconsistent_data", "La factura aún no tiene fecha de emisión: se fija al firmarla.");
  }

  const documentNumber = await customerDocumentForInvoice(
    db,
    { projectId, residentId: invoice.residentId, invoiceId },
    options.piiKeyring,
  );
  const customer = customerSchema.safeParse({ documentNumber, name: invoice.customerName });
  if (!customer.success) {
    throw new InvoicingError("customer_incomplete", [...new Set(customer.error.issues.map((i) => i.message))].join(" "));
  }

  return renderInvoiceXml({
    ambient: config.ambientCode,
    software: { id: config.softwareId, pin: config.softwarePin },
    technicalKey: config.technicalKey,
    resolution: {
      number: invoice.resolutionNumber,
      validFrom: invoice.validFrom,
      validTo: invoice.validTo,
      prefix: invoice.rangePrefix,
      from: invoice.rangeFrom,
      to: invoice.rangeTo,
    },
    prefix: invoice.prefix,
    number: invoice.number,
    issueDate: invoice.issueDate,
    issueTime: bogotaIssueTime(invoice.issuedAt),
    // Contado: vence el mismo día de emisión.
    dueDate: invoice.issueDate,
    period: null,
    notes: [`Manzana ${invoice.blockNumber} · Lote ${invoice.lotNumber}`],
    issuer: parsedIssuer.issuer,
    customer: customer.data,
    payment: { form: PAYMENT_FORM.cash, meansCode: PAYMENT_MEANS.bankDebitTransfer },
    lines: lines.map((l) => ({
      description: l.description,
      itemCode: ITEM_CODES[l.concept],
      base: l.base,
      vat: l.vat,
      total: l.total,
      vatRatePct: l.vatRatePct,
    })),
  });
}
