import "server-only";

import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";

import { parseInvoiceIssuer } from "@/config/fiscal";
import { creditNoteLines, creditNotes, invoiceLines, invoiceNumberingRanges, invoices, lots, residents } from "@/db/schema";
import { TIME_ZONE } from "@/lib/dates";

import type { Db } from "../../auth/types";
import type { PiiKeyring } from "../../crypto/pii";
import { customerDocumentForInvoice } from "../customer-document";
import { DianConfig, DianConfigError, loadDianConfig } from "../dian-env";
import { InvoicingError } from "../errors";

import { ITEM_CODES, PAYMENT_FORM, PAYMENT_MEANS } from "./codes";
import { renderCreditNoteXml, renderInvoiceXml, type UblCreditNote, type UblInvoice } from "./render";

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
 * bancaria) en la de un pago, e «instrumento no definido» (código 1) en la de una
 * aplicación de saldo a favor.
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
      paymentId: invoices.paymentId,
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
    notes: [
      `Manzana ${invoice.blockNumber} · Lote ${invoice.lotNumber}`,
      ...(invoice.paymentId ? [] : [APPLICATION_NOTE]),
    ],
    issuer: parsedIssuer.issuer,
    customer: customer.data,
    // Pago: PSE. Aplicación de saldo a favor: no entra dinero, «instrumento no definido».
    payment: {
      form: PAYMENT_FORM.cash,
      meansCode: invoice.paymentId ? PAYMENT_MEANS.bankDebitTransfer : PAYMENT_MEANS.undefinedInstrument,
    },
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

/** Nota de la factura de una aplicación de saldo a favor (sin datos personales). */
export const APPLICATION_NOTE = "Pagado con saldo a favor del lote (rebaja con nota crédito).";

const customerEmail = z.email().max(320);

/**
 * XML UBL 2.1 de una nota crédito (anexo 1.9, CustomizationID 20) y su CUDE.
 * Lee la nota, sus líneas y la factura que referencia, solo del proyecto
 * `scope.projectId`. El adquiriente es el de la factura: su cédula se descifra
 * aquí (uso en `audit_log`). Toma la fecha y la hora de emisión que se fijaron al
 * firmar (`signCreditNote`).
 */
export async function buildCreditNoteXml(
  db: Db,
  scope: { projectId: string },
  creditNoteId: string,
  options: BuildInvoiceXmlOptions = {},
): Promise<UblCreditNote> {
  const { projectId } = scope;
  const parsedIssuer = options.issuer === undefined ? parseInvoiceIssuer() : parseInvoiceIssuer(options.issuer);
  if (!parsedIssuer.ok) {
    throw new InvoicingError("issuer_incomplete", `Datos fiscales del emisor incompletos: ${parsedIssuer.problems.join(" ")}`);
  }
  const config = loadConfig(options.config);

  const [note] = await db
    .select({
      id: creditNotes.id,
      invoiceId: creditNotes.invoiceId,
      correctionCode: creditNotes.correctionCode,
      note: creditNotes.note,
      prefix: creditNotes.prefix,
      number: creditNotes.number,
      issueDate: creditNotes.issueDate,
      issuedAt: creditNotes.issuedAt,
      subtotal: creditNotes.subtotal,
      vat: creditNotes.vat,
      total: creditNotes.total,
      invoicePrefix: invoices.prefix,
      invoiceNumber: invoices.number,
      invoiceCufe: invoices.cufe,
      invoiceIssueDate: invoices.issueDate,
      residentId: invoices.residentId,
      blockNumber: lots.blockNumber,
      lotNumber: lots.lotNumber,
      customerName: residents.fullName,
      customerEmail: residents.email,
    })
    .from(creditNotes)
    .innerJoin(invoices, and(eq(invoices.projectId, creditNotes.projectId), eq(invoices.id, creditNotes.invoiceId)))
    .innerJoin(lots, and(eq(lots.projectId, creditNotes.projectId), eq(lots.id, creditNotes.lotId)))
    .innerJoin(residents, and(eq(residents.projectId, invoices.projectId), eq(residents.id, invoices.residentId)))
    .where(and(eq(creditNotes.projectId, projectId), eq(creditNotes.id, creditNoteId)));
  if (!note) throw new InvoicingError("inconsistent_data", "La nota crédito no existe en este proyecto.");
  if (!note.invoiceCufe || !note.invoiceIssueDate) {
    throw new InvoicingError("inconsistent_data", "La factura de la nota crédito no está firmada.");
  }

  const lines = await db
    .select({
      concept: creditNoteLines.concept,
      description: creditNoteLines.description,
      base: creditNoteLines.base,
      vat: creditNoteLines.vat,
      total: creditNoteLines.total,
      vatRatePct: creditNoteLines.vatRatePct,
    })
    .from(creditNoteLines)
    .where(and(eq(creditNoteLines.projectId, projectId), eq(creditNoteLines.creditNoteId, creditNoteId)))
    .orderBy(asc(creditNoteLines.lineNumber));
  const sum = (pick: (l: (typeof lines)[number]) => number) => lines.reduce((acc, l) => acc + pick(l), 0);
  if (lines.length === 0 || sum((l) => l.base) !== note.subtotal || sum((l) => l.vat) !== note.vat || sum((l) => l.total) !== note.total) {
    throw new InvoicingError("inconsistent_data", "Los totales de la nota crédito no cuadran con sus líneas.");
  }
  if (note.issueDate === null || note.issuedAt === null) {
    throw new InvoicingError("inconsistent_data", "La nota crédito aún no tiene fecha de emisión: se fija al firmarla.");
  }

  const documentNumber = await customerDocumentForInvoice(
    db,
    { projectId, residentId: note.residentId, invoiceId: note.invoiceId, creditNoteId },
    options.piiKeyring,
  );
  const customer = customerSchema.safeParse({ documentNumber, name: note.customerName });
  if (!customer.success) {
    throw new InvoicingError("customer_incomplete", [...new Set(customer.error.issues.map((i) => i.message))].join(" "));
  }
  // El correo es opcional para el consumidor final (CAK55): solo va si es válido.
  const email = customerEmail.safeParse(note.customerEmail?.trim());

  return renderCreditNoteXml({
    ambient: config.ambientCode,
    software: { id: config.softwareId, pin: config.softwarePin },
    prefix: note.prefix,
    number: note.number,
    issueDate: note.issueDate,
    issueTime: bogotaIssueTime(note.issuedAt),
    correctionCode: note.correctionCode,
    notes: [note.note, `Manzana ${note.blockNumber} · Lote ${note.lotNumber}`],
    invoice: { id: `${note.invoicePrefix}${note.invoiceNumber}`, cufe: note.invoiceCufe, issueDate: note.invoiceIssueDate },
    issuer: parsedIssuer.issuer,
    customer: { ...customer.data, email: email.success ? email.data : null },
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
