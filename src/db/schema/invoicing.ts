import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  char,
  check,
  date,
  decimal,
  foreignKey,
  index,
  int,
  mediumtext,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  smallint,
  tinyint,
  unique,
  varchar,
} from "drizzle-orm/mysql-core";

import { adjustments } from "./adjustments";
import { id, json, utcDatetime, utcNow, uuid } from "./columns";
import { fees } from "./fees";
import { lots } from "./lots";
import { paymentAllocations, payments } from "./payments";
import { projects } from "./projects";
import { residents } from "./residents";
import { users } from "./users";

/**
 * Facturación electrónica DIAN: una factura por pago aprobado. Todos los
 * valores llevan el IVA incluido: el valor nunca cambia, se separa en base + IVA
 * (`splitVat`) línea por línea. Inmutabilidad con triggers (migración 0009): en
 * facturas y notas solo cambian el estado DIAN, el CUFE/CUDE y la emisión al firmar.
 */

/** Tarifa con dos decimales, en % (`19.00`). Nunca fija en el código. */
const ratePct = (name: string) => decimal(name, { precision: 5, scale: 2 });

/** Prefijo DIAN: hasta 4 letras o dígitos (puede ir vacío). */
const prefix = () => varchar("prefix", { length: 4 }).notNull();

/** Pesos COP enteros. */
const cop = (name: string) => bigint(name, { mode: "number" }).notNull();

/**
 * Tarifa del IVA de un proyecto desde una fecha (`valid_from`) hasta la siguiente.
 * Inmutable: un cambio de tarifa es una fila nueva con su fecha.
 */
export const vatRates = mysqlTable(
  "vat_rates",
  {
    id: id(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    validFrom: date("valid_from", { mode: "string" }).notNull(),
    /** % (`19.00`). */
    ratePct: ratePct("rate_pct").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    unique("vat_rates_project_valid_from_unique").on(t.projectId, t.validFrom),
    check("vat_rates_rate_range", sql`${t.ratePct} >= 0 and ${t.ratePct} <= 100`),
  ],
);

/**
 * Resolución de numeración de la DIAN de un proyecto. La clave técnica NO va
 * aquí: va en la variable de entorno `DIAN_TECHNICAL_KEY`. Solo cambia
 * `next_number`, y solo hacia arriba (trigger), dentro de la transacción que
 * numera la factura: así no quedan huecos.
 */
export const invoiceNumberingRanges = mysqlTable(
  "invoice_numbering_ranges",
  {
    id: id(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    resolutionNumber: varchar("resolution_number", { length: 30 }).notNull(),
    resolutionDate: date("resolution_date", { mode: "string" }).notNull(),
    prefix: prefix(),
    rangeFrom: bigint("range_from", { mode: "number" }).notNull(),
    rangeTo: bigint("range_to", { mode: "number" }).notNull(),
    validFrom: date("valid_from", { mode: "string" }).notNull(),
    validTo: date("valid_to", { mode: "string" }).notNull(),
    /** Siguiente consecutivo libre. `range_to + 1`: agotado. */
    nextNumber: bigint("next_number", { mode: "number" }).notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    unique("invoice_numbering_ranges_resolution_unique").on(t.projectId, t.resolutionNumber, t.prefix),
    unique("invoice_numbering_ranges_project_id_prefix_unique").on(t.projectId, t.id, t.prefix),
    check("invoice_numbering_ranges_prefix_format", sql`${t.prefix} regexp '(?-i)^[A-Z0-9]{0,4}$'`),
    check("invoice_numbering_ranges_resolution_not_empty", sql`length(trim(${t.resolutionNumber})) > 0`),
    check(
      "invoice_numbering_ranges_bounds",
      sql`${t.rangeFrom} >= 1 and ${t.rangeTo} >= ${t.rangeFrom}
        and ${t.nextNumber} between ${t.rangeFrom} and ${t.rangeTo} + 1`,
    ),
    check("invoice_numbering_ranges_validity", sql`${t.validTo} >= ${t.validFrom}`),
    index("invoice_numbering_ranges_project_idx").on(t.projectId, t.validFrom),
  ],
);

export const DIAN_STATUSES = ["draft", "signed", "sent", "accepted", "rejected"] as const;

/**
 * Factura electrónica de un pago aprobado (adquiriente: el residente que pagó):
 * una por pago, con exactamente lo que el pago imputa (`payment_allocations`) y,
 * si sobró, el anticipo (saldo a favor). Solo cambian `dian_status`, `cufe` y la
 * fecha de emisión, que se fija una vez al firmar (trigger). Vence el mismo día
 * de emisión (contado).
 */
export const invoices = mysqlTable(
  "invoices",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    /** El pago facturado. Uno por factura y una factura por pago. */
    paymentId: uuid("payment_id").notNull(),
    /** Adquiriente: el residente que hizo el pago. */
    residentId: uuid("resident_id").notNull(),
    numberingRangeId: uuid("numbering_range_id").notNull(),
    prefix: prefix(),
    number: bigint("number", { mode: "number" }).notNull(),
    /**
     * Fecha y hora de emisión: vacías en el borrador, se fijan una sola vez al
     * firmar (la DIAN exige que coincidan con la firma, FAD09e). `issue_date` es
     * el día en Colombia de `issued_at` (instante UTC). El vencimiento es ese mismo día.
     */
    issueDate: date("issue_date", { mode: "string" }),
    issuedAt: utcDatetime("issued_at"),
    subtotal: cop("subtotal"),
    vat: cop("vat"),
    total: cop("total"),
    dianStatus: mysqlEnum("dian_status", DIAN_STATUSES).notNull().default("draft"),
    /** Código único de la factura (SHA-384 en hexadecimal: 96 caracteres). */
    cufe: varchar("cufe", { length: 96 }),
    /** Null si la crea un proceso del sistema. */
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    unique("invoices_prefix_number_unique").on(t.prefix, t.number),
    unique("invoices_payment_unique").on(t.paymentId),
    unique("invoices_project_id_unique").on(t.projectId, t.id),
    unique("invoices_project_lot_id_unique").on(t.projectId, t.lotId, t.id),
    // Destino de las líneas: cada línea es del mismo pago que su factura.
    unique("invoices_project_id_payment_unique").on(t.projectId, t.id, t.paymentId),
    foreignKey({ name: "invoices_lot_fk", columns: [t.projectId, t.lotId], foreignColumns: [lots.projectId, lots.id] }),
    foreignKey({
      name: "invoices_payment_fk",
      columns: [t.projectId, t.lotId, t.paymentId],
      foreignColumns: [payments.projectId, payments.lotId, payments.id],
    }),
    foreignKey({
      name: "invoices_resident_fk",
      columns: [t.projectId, t.residentId],
      foreignColumns: [residents.projectId, residents.id],
    }),
    // El prefijo es el de su resolución, del mismo proyecto.
    foreignKey({
      name: "invoices_numbering_range_fk",
      columns: [t.projectId, t.numberingRangeId, t.prefix],
      foreignColumns: [invoiceNumberingRanges.projectId, invoiceNumberingRanges.id, invoiceNumberingRanges.prefix],
    }),
    check("invoices_amounts", sql`${t.subtotal} >= 0 and ${t.vat} >= 0 and ${t.total} = ${t.subtotal} + ${t.vat}`),
    check("invoices_number_positive", sql`${t.number} > 0`),
    // Fecha y hora van juntas; Colombia es UTC-5 todo el año (sin horario de verano).
    check(
      "invoices_issue_consistent",
      sql`(${t.issueDate} is null) = (${t.issuedAt} is null) and (${t.issuedAt} is null or ${t.issueDate} = cast(${t.issuedAt} - interval 5 hour as date))`,
    ),
    check("invoices_cufe_format", sql`${t.cufe} is null or ${t.cufe} regexp '(?-i)^[0-9a-f]{96}$'`),
    // Borrador: sin CUFE. Firmada o después: con CUFE y fecha de emisión.
    check("invoices_draft_without_cufe", sql`(${t.dianStatus} = 'draft') = (${t.cufe} is null)`),
    check("invoices_signed_issued", sql`${t.dianStatus} = 'draft' or ${t.issuedAt} is not null`),
    index("invoices_project_issue_idx").on(t.projectId, t.issueDate),
  ],
);

export const INVOICE_LINE_CONCEPTS = ["ordinary_fee", "extraordinary_fee", "fine", "late_interest", "advance_payment"] as const;

/**
 * Línea de una factura. Inmutable. Toda línea es del pago de su factura. Las de
 * cuotas, multas e intereses apuntan a su imputación (`payment_allocations`:
 * pago + cuota): la de intereses lleva la mora imputada y la de la cuota, el
 * capital. La de anticipo (`advance_payment`) no tiene cuota: es el excedente del
 * pago (saldo a favor). Lo que después se aplique de ese saldo a una cuota no se
 * factura: no es una imputación de un pago.
 */
export const invoiceLines = mysqlTable(
  "invoice_lines",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    invoiceId: uuid("invoice_id").notNull(),
    paymentId: uuid("payment_id").notNull(),
    lineNumber: smallint("line_number").notNull(),
    concept: mysqlEnum("concept", INVOICE_LINE_CONCEPTS).notNull(),
    /** Cuota de la imputación; null solo en el anticipo. */
    feeId: uuid("fee_id"),
    /** Texto de la línea en la factura, con el periodo de origen del cargo. */
    description: varchar("description", { length: 300 }).notNull(),
    base: cop("base"),
    vatRatePct: ratePct("vat_rate_pct").notNull(),
    vat: cop("vat"),
    total: cop("total"),
    /** 1 en el anticipo: con `payment_id`, un solo anticipo por pago (MariaDB no tiene índices parciales). */
    advanceMarker: tinyint("advance_marker").generatedAlwaysAs(sql`case when concept = 'advance_payment' then 1 end`, {
      mode: "stored",
    }),
  },
  (t) => [
    unique("invoice_lines_invoice_line_unique").on(t.invoiceId, t.lineNumber),
    // Cada imputación se factura una sola vez: su mora en una línea y su capital en otra.
    unique("invoice_lines_allocation_unique").on(t.paymentId, t.feeId, t.concept),
    unique("invoice_lines_advance_unique").on(t.paymentId, t.advanceMarker),
    foreignKey({
      name: "invoice_lines_invoice_fk",
      columns: [t.projectId, t.invoiceId, t.paymentId],
      foreignColumns: [invoices.projectId, invoices.id, invoices.paymentId],
    }),
    foreignKey({
      name: "invoice_lines_allocation_fk",
      columns: [t.projectId, t.paymentId, t.feeId],
      foreignColumns: [paymentAllocations.projectId, paymentAllocations.paymentId, paymentAllocations.feeId],
    }),
    check("invoice_lines_amounts", sql`${t.base} >= 0 and ${t.vat} >= 0 and ${t.total} = ${t.base} + ${t.vat} and ${t.total} > 0`),
    check("invoice_lines_rate_range", sql`${t.vatRatePct} >= 0 and ${t.vatRatePct} <= 100`),
    check("invoice_lines_line_positive", sql`${t.lineNumber} > 0`),
    check("invoice_lines_advance_without_fee", sql`(${t.concept} = 'advance_payment') = (${t.feeId} is null)`),
    check("invoice_lines_description_present", sql`char_length(trim(${t.description})) > 0`),
  ],
);

export const INVOICE_REQUEST_STATUSES = ["pending", "done"] as const;

/**
 * Solicitud de factura de un pago: la inserta la transacción del pago (sin
 * numeración ni validación fiscal) y la resuelve `processInvoiceRequest` en su
 * propia transacción. Así un fallo de facturación nunca impide ni deshace un
 * pago. Solo cambian el estado (de pending a done, una vez), la factura, los
 * intentos (solo hacia arriba), el último error y las fechas (trigger). Nunca se borra.
 */
export const invoiceRequests = mysqlTable(
  "invoice_requests",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    paymentId: uuid("payment_id").notNull(),
    status: mysqlEnum("status", INVOICE_REQUEST_STATUSES).notNull().default("pending"),
    invoiceId: uuid("invoice_id"),
    attempts: int("attempts", { unsigned: true }).notNull().default(0),
    /** Motivo del último fallo, sin datos personales. */
    lastError: varchar("last_error", { length: 1000 }),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    lastAttemptAt: utcDatetime("last_attempt_at"),
    processedAt: utcDatetime("processed_at"),
  },
  (t) => [
    unique("invoice_requests_payment_unique").on(t.paymentId),
    unique("invoice_requests_invoice_unique").on(t.invoiceId),
    foreignKey({
      name: "invoice_requests_payment_fk",
      columns: [t.projectId, t.lotId, t.paymentId],
      foreignColumns: [payments.projectId, payments.lotId, payments.id],
    }),
    foreignKey({
      name: "invoice_requests_invoice_fk",
      columns: [t.projectId, t.invoiceId, t.paymentId],
      foreignColumns: [invoices.projectId, invoices.id, invoices.paymentId],
    }),
    check(
      "invoice_requests_done",
      sql`(${t.status} = 'done') = (${t.invoiceId} is not null) and (${t.status} = 'done') = (${t.processedAt} is not null)`,
    ),
    index("invoice_requests_project_status_idx").on(t.projectId, t.status, t.createdAt),
  ],
);

/**
 * Nota crédito sobre una factura, originada por un ajuste. Solo cambian
 * `dian_status` y `cude` (trigger).
 */
export const creditNotes = mysqlTable(
  "credit_notes",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    invoiceId: uuid("invoice_id").notNull(),
    adjustmentId: uuid("adjustment_id").notNull(),
    prefix: prefix(),
    number: bigint("number", { mode: "number" }).notNull(),
    issueDate: date("issue_date", { mode: "string" }).notNull(),
    subtotal: cop("subtotal"),
    vat: cop("vat"),
    total: cop("total"),
    dianStatus: mysqlEnum("dian_status", DIAN_STATUSES).notNull().default("draft"),
    /** Código único de la nota (SHA-384 en hexadecimal). */
    cude: varchar("cude", { length: 96 }),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    unique("credit_notes_prefix_number_unique").on(t.prefix, t.number),
    unique("credit_notes_adjustment_unique").on(t.adjustmentId),
    unique("credit_notes_project_id_unique").on(t.projectId, t.id),
    foreignKey({
      name: "credit_notes_invoice_fk",
      columns: [t.projectId, t.lotId, t.invoiceId],
      foreignColumns: [invoices.projectId, invoices.lotId, invoices.id],
    }),
    foreignKey({
      name: "credit_notes_adjustment_fk",
      columns: [t.projectId, t.lotId, t.adjustmentId],
      foreignColumns: [adjustments.projectId, adjustments.lotId, adjustments.id],
    }),
    check("credit_notes_amounts", sql`${t.subtotal} >= 0 and ${t.vat} >= 0 and ${t.total} = ${t.subtotal} + ${t.vat}`),
    check("credit_notes_number_positive", sql`${t.number} > 0`),
    check("credit_notes_prefix_format", sql`${t.prefix} regexp '(?-i)^[A-Z0-9]{0,4}$'`),
    check("credit_notes_cude_format", sql`${t.cude} is null or ${t.cude} regexp '(?-i)^[0-9a-f]{96}$'`),
    check("credit_notes_draft_without_cude", sql`${t.dianStatus} <> 'draft' or ${t.cude} is null`),
  ],
);

/** Línea de una nota crédito. Inmutable. */
export const creditNoteLines = mysqlTable(
  "credit_note_lines",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    creditNoteId: uuid("credit_note_id").notNull(),
    lineNumber: smallint("line_number").notNull(),
    concept: mysqlEnum("concept", INVOICE_LINE_CONCEPTS).notNull(),
    feeId: uuid("fee_id"),
    base: cop("base"),
    vatRatePct: ratePct("vat_rate_pct").notNull(),
    vat: cop("vat"),
    total: cop("total"),
  },
  (t) => [
    unique("credit_note_lines_note_line_unique").on(t.creditNoteId, t.lineNumber),
    foreignKey({
      name: "credit_note_lines_note_fk",
      columns: [t.projectId, t.creditNoteId],
      foreignColumns: [creditNotes.projectId, creditNotes.id],
    }),
    foreignKey({
      name: "credit_note_lines_fee_fk",
      columns: [t.projectId, t.feeId],
      foreignColumns: [fees.projectId, fees.id],
    }),
    check("credit_note_lines_amounts", sql`${t.base} >= 0 and ${t.vat} >= 0 and ${t.total} = ${t.base} + ${t.vat}`),
    check("credit_note_lines_rate_range", sql`${t.vatRatePct} >= 0 and ${t.vatRatePct} <= 100`),
    check("credit_note_lines_line_positive", sql`${t.lineNumber} > 0`),
    check("credit_note_lines_fee_required", sql`${t.concept} = 'advance_payment' or ${t.feeId} is not null`),
  ],
);

/**
 * Cada envío a la DIAN y su respuesta, de una factura o de una nota crédito
 * (exactamente una). Solo inserción.
 */
export const DIAN_OPERATIONS = ["SendTestSetAsync", "SendBillSync", "GetStatusZip", "GetStatus"] as const;

export const dianSubmissions = mysqlTable(
  "dian_submissions",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    invoiceId: uuid("invoice_id"),
    creditNoteId: uuid("credit_note_id"),
    /** Operación del servicio web de la DIAN (anexo 7.9-7.12). */
    operation: mysqlEnum("operation", DIAN_OPERATIONS).notNull(),
    submittedAt: utcDatetime("submitted_at").notNull(),
    /** Nombre del ZIP enviado (nomenclatura del anexo 6.5.8); null en las consultas. */
    fileName: varchar("file_name", { length: 100 }),
    /** `ZipKey` (envío asíncrono) o `XmlDocumentKey` (CUFE) que devuelve la DIAN, o el que se consultó. */
    trackId: varchar("track_id", { length: 100 }),
    /** `IsValid` de la respuesta; null si la DIAN no lo informó (envío asíncrono o sin procesar). */
    isValid: boolean("is_valid"),
    /** Código de estado de la respuesta (p. ej. `00`, `99`). */
    responseCode: varchar("response_code", { length: 20 }),
    /** `StatusDescription` / `StatusMessage`, sin datos personales. */
    statusDescription: varchar("status_description", { length: 1000 }),
    /** Reglas incumplidas y notificaciones (lista de textos), sin datos personales. */
    responseMessages: json("response_messages"),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    foreignKey({
      name: "dian_submissions_invoice_fk",
      columns: [t.projectId, t.invoiceId],
      foreignColumns: [invoices.projectId, invoices.id],
    }),
    foreignKey({
      name: "dian_submissions_credit_note_fk",
      columns: [t.projectId, t.creditNoteId],
      foreignColumns: [creditNotes.projectId, creditNotes.id],
    }),
    check("dian_submissions_one_document", sql`(${t.invoiceId} is not null) + (${t.creditNoteId} is not null) = 1`),
    index("dian_submissions_invoice_idx").on(t.invoiceId),
    index("dian_submissions_credit_note_idx").on(t.creditNoteId),
  ],
);

export const INVOICE_DOCUMENT_KINDS = ["signed_xml", "application_response", "attached_document"] as const;

/**
 * Documentos de una factura: el XML firmado, la respuesta de la DIAN
 * (ApplicationResponse) y el AttachedDocument. Solo inserción (triggers de la
 * migración 0009). `sha256` es el hash del contenido y la base lo comprueba.
 */
export const invoiceDocuments = mysqlTable(
  "invoice_documents",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    invoiceId: uuid("invoice_id").notNull(),
    kind: mysqlEnum("kind", INVOICE_DOCUMENT_KINDS).notNull(),
    content: mediumtext("content").notNull(),
    sha256: char("sha256", { length: 64 }).notNull(),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    /** 1 en el XML firmado: con `invoice_id`, un solo XML firmado por factura. */
    signedMarker: tinyint("signed_marker").generatedAlwaysAs(sql`case when kind = 'signed_xml' then 1 end`, {
      mode: "stored",
    }),
  },
  (t) => [
    foreignKey({
      name: "invoice_documents_invoice_fk",
      columns: [t.projectId, t.invoiceId],
      foreignColumns: [invoices.projectId, invoices.id],
    }),
    unique("invoice_documents_signed_unique").on(t.invoiceId, t.signedMarker),
    check("invoice_documents_sha256", sql`${t.sha256} = sha2(${t.content}, 256)`),
  ],
);

/**
 * Consecutivo anual de los archivos enviados a la DIAN por emisor (`dddddddd` del
 * nombre del XML y del ZIP, anexo 6.5.7-6.5.8): empieza en 1 cada 1 de enero. No
 * es un dato de un proyecto sino del emisor (su NIT). Solo sube (trigger de la
 * migración 0009) y nunca se borra.
 */
export const dianFileSequences = mysqlTable(
  "dian_file_sequences",
  {
    /** NIT del emisor sin DV. */
    issuerNit: varchar("issuer_nit", { length: 10 }).notNull(),
    year: smallint("year").notNull(),
    lastValue: int("last_value", { unsigned: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.issuerNit, t.year] }),
    check("dian_file_sequences_range", sql`${t.lastValue} between 1 and 4294967295`),
  ],
);
