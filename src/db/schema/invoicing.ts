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
import { lots } from "./lots";
import { lotCreditApplications, lotCreditMovements, paymentAllocations, payments } from "./payments";
import { projects } from "./projects";
import { reservationRefunds } from "./reservation-refunds";
import { residents } from "./residents";
import { users } from "./users";

/**
 * Facturación electrónica DIAN: una factura por pago aprobado y notas crédito sobre ellas. Todos los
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
 * Factura electrónica. Su origen es exactamente uno de los dos:
 * - un pago aprobado (`payment_id`; adquiriente: el residente que pagó): una por
 *   pago, con exactamente lo que el pago imputa (`payment_allocations`) y, si
 *   sobró, el anticipo (saldo a favor); medio de pago PSE;
 * - una aplicación de un saldo a favor de origen rebaja (`credit_application_id`,
 *   el movimiento `application`): una por aplicación, con exactamente lo que
 *   aplica (`lot_credit_applications`); medio de pago «instrumento no definido»,
 *   porque no entra dinero. El saldo de origen anticipo ya se facturó en su pago.
 * Solo cambian `dian_status`, `cufe` y la fecha de emisión, que se fija una vez
 * al firmar (trigger). Vence el mismo día de emisión (contado).
 */
export const invoices = mysqlTable(
  "invoices",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    /** El pago facturado (una factura por pago). Null en la de una aplicación de saldo a favor. */
    paymentId: uuid("payment_id"),
    /** La aplicación de saldo a favor de rebaja facturada (una factura por aplicación). Null en la de un pago. */
    creditApplicationId: uuid("credit_application_id"),
    /** Adquiriente: el residente que hizo el pago (en una aplicación, el del pago rebajado). */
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
    unique("invoices_credit_application_unique").on(t.creditApplicationId),
    unique("invoices_project_id_unique").on(t.projectId, t.id),
    unique("invoices_project_lot_id_unique").on(t.projectId, t.lotId, t.id),
    // Destino de las líneas: cada línea es del mismo pago que su factura.
    unique("invoices_project_id_payment_unique").on(t.projectId, t.id, t.paymentId),
    unique("invoices_project_id_application_unique").on(t.projectId, t.id, t.creditApplicationId),
    foreignKey({ name: "invoices_lot_fk", columns: [t.projectId, t.lotId], foreignColumns: [lots.projectId, lots.id] }),
    foreignKey({
      name: "invoices_payment_fk",
      columns: [t.projectId, t.lotId, t.paymentId],
      foreignColumns: [payments.projectId, payments.lotId, payments.id],
    }),
    foreignKey({
      name: "invoices_credit_application_fk",
      columns: [t.projectId, t.lotId, t.creditApplicationId],
      foreignColumns: [lotCreditMovements.projectId, lotCreditMovements.lotId, lotCreditMovements.id],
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
    check("invoices_one_source", sql`(${t.paymentId} is not null) + (${t.creditApplicationId} is not null) = 1`),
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
    // Barrido de la facturación (Inngest): facturas sin enviar o sin respuesta final, de todos los proyectos.
    index("invoices_dian_status_idx").on(t.dianStatus, t.createdAt),
  ],
);

export const INVOICE_LINE_CONCEPTS = [
  "ordinary_fee",
  "extraordinary_fee",
  "fine",
  "late_interest",
  "advance_payment",
  "reservation",
] as const;

/**
 * Línea de una factura. Inmutable. Toda línea es del mismo origen que su factura
 * (su pago o su aplicación de saldo a favor). Las de cuotas, multas e intereses
 * apuntan a su imputación (`payment_allocations`: pago + cuota) o a su
 * aplicación (`lot_credit_applications`: aplicación + cuota): la de intereses
 * lleva la mora y la de la cuota, el capital. La de anticipo (`advance_payment`,
 * solo de un pago) no tiene cuota: es el excedente del pago (saldo a favor). Lo
 * que después se aplique de ese anticipo a una cuota no se factura; lo que se
 * aplique de un saldo de rebaja, sí (su propia factura). La de reserva
 * (`reservation`, solo de un pago) tampoco tiene cuota: es el valor de la
 * reserva, la única línea de la factura de su pago.
 */
export const invoiceLines = mysqlTable(
  "invoice_lines",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    invoiceId: uuid("invoice_id").notNull(),
    /** Origen: el pago de la factura, o la aplicación de saldo a favor (exactamente uno). */
    paymentId: uuid("payment_id"),
    creditApplicationId: uuid("credit_application_id"),
    lineNumber: smallint("line_number").notNull(),
    concept: mysqlEnum("concept", INVOICE_LINE_CONCEPTS).notNull(),
    /** Cuota de la imputación; null solo en el anticipo y en la reserva. */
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
    /** 1 en la línea de reserva: con `payment_id`, una sola línea de reserva por pago. */
    reservationMarker: tinyint("reservation_marker").generatedAlwaysAs(sql`case when concept = 'reservation' then 1 end`, {
      mode: "stored",
    }),
  },
  (t) => [
    unique("invoice_lines_invoice_line_unique").on(t.invoiceId, t.lineNumber),
    // Cada imputación se factura una sola vez: su mora en una línea y su capital en otra.
    unique("invoice_lines_allocation_unique").on(t.paymentId, t.feeId, t.concept),
    unique("invoice_lines_advance_unique").on(t.paymentId, t.advanceMarker),
    unique("invoice_lines_reservation_unique").on(t.paymentId, t.reservationMarker),
    // Cada aplicación de saldo a favor se factura una sola vez: su mora en una línea y su capital en otra.
    unique("invoice_lines_application_unique").on(t.creditApplicationId, t.feeId, t.concept),
    // Destino de las líneas de notas crédito: la línea es de esa factura y de ese proyecto.
    unique("invoice_lines_project_invoice_id_unique").on(t.projectId, t.invoiceId, t.id),
    foreignKey({
      name: "invoice_lines_invoice_fk",
      columns: [t.projectId, t.invoiceId, t.paymentId],
      foreignColumns: [invoices.projectId, invoices.id, invoices.paymentId],
    }),
    foreignKey({
      name: "invoice_lines_application_invoice_fk",
      columns: [t.projectId, t.invoiceId, t.creditApplicationId],
      foreignColumns: [invoices.projectId, invoices.id, invoices.creditApplicationId],
    }),
    foreignKey({
      name: "invoice_lines_credit_application_fk",
      columns: [t.creditApplicationId, t.feeId],
      foreignColumns: [lotCreditApplications.movementId, lotCreditApplications.feeId],
    }),
    foreignKey({
      name: "invoice_lines_allocation_fk",
      columns: [t.projectId, t.paymentId, t.feeId],
      foreignColumns: [paymentAllocations.projectId, paymentAllocations.paymentId, paymentAllocations.feeId],
    }),
    check("invoice_lines_amounts", sql`${t.base} >= 0 and ${t.vat} >= 0 and ${t.total} = ${t.base} + ${t.vat} and ${t.total} > 0`),
    check("invoice_lines_rate_range", sql`${t.vatRatePct} >= 0 and ${t.vatRatePct} <= 100`),
    check("invoice_lines_line_positive", sql`${t.lineNumber} > 0`),
    check("invoice_lines_advance_without_fee", sql`(${t.concept} in ('advance_payment', 'reservation')) = (${t.feeId} is null)`),
    check("invoice_lines_reservation_from_payment", sql`${t.concept} <> 'reservation' or ${t.paymentId} is not null`),
    check("invoice_lines_one_source", sql`(${t.paymentId} is not null) + (${t.creditApplicationId} is not null) = 1`),
    check("invoice_lines_advance_from_payment", sql`${t.concept} <> 'advance_payment' or ${t.paymentId} is not null`),
    check("invoice_lines_description_present", sql`char_length(trim(${t.description})) > 0`),
  ],
);

export const INVOICE_REQUEST_STATUSES = ["pending", "done"] as const;

/**
 * Solicitud de factura de un pago, o de una aplicación de saldo a favor de rebaja
 * (exactamente uno): la inserta la transacción del pago o de la aplicación (sin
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
    paymentId: uuid("payment_id"),
    /** La aplicación de saldo a favor (movimiento `application`) de un saldo de rebaja. */
    creditApplicationId: uuid("credit_application_id"),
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
    unique("invoice_requests_credit_application_unique").on(t.creditApplicationId),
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
    foreignKey({
      name: "invoice_requests_credit_application_fk",
      columns: [t.projectId, t.lotId, t.creditApplicationId],
      foreignColumns: [lotCreditMovements.projectId, lotCreditMovements.lotId, lotCreditMovements.id],
    }),
    foreignKey({
      name: "invoice_requests_application_invoice_fk",
      columns: [t.projectId, t.invoiceId, t.creditApplicationId],
      foreignColumns: [invoices.projectId, invoices.id, invoices.creditApplicationId],
    }),
    check("invoice_requests_one_source", sql`(${t.paymentId} is not null) + (${t.creditApplicationId} is not null) = 1`),
    check(
      "invoice_requests_done",
      sql`(${t.status} = 'done') = (${t.invoiceId} is not null) and (${t.status} = 'done') = (${t.processedAt} is not null)`,
    ),
    index("invoice_requests_project_status_idx").on(t.projectId, t.status, t.createdAt),
    // Barrido de la facturación (Inngest): solicitudes pendientes de todos los proyectos.
    index("invoice_requests_status_idx").on(t.status, t.createdAt),
  ],
);

/**
 * Origen de la nota crédito. `application_reversal`: anulación de la factura de
 * una aplicación de saldo a favor de rebaja cuando se revierte el pago rebajado.
 * `reservation_refund`: devolución registrada del pago de una reserva.
 */
export const CREDIT_NOTE_ORIGINS = [
  "payment_reversal",
  "credit_refund",
  "manual_adjustment",
  "application_reversal",
  "reservation_refund",
] as const;

/**
 * Concepto de corrección de la nota crédito (`cac:DiscrepancyResponse/cbc:ResponseCode`,
 * tabla 13.2.4 del anexo 1.9). Kopro usa 1 (devolución parcial), 2 (anulación) y 3 (rebaja).
 */
export const CREDIT_NOTE_CORRECTION_CODES = ["1", "2", "3", "4", "5", "6"] as const;

export const CREDIT_NOTE_REQUEST_STATUSES = ["pending", "done", "not_needed"] as const;

/**
 * Solicitud de nota crédito, idempotente por su origen: la reversión de un pago
 * (`adjustment_id` del ajuste `payment_reversal`), la devolución de un saldo a
 * favor (`refund_movement_id`) o la rebaja del panel (`adjustment_id` del ajuste
 * `credit_note`, con sus líneas en `credit_note_request_lines`) o, al revertirse
 * un pago rebajado, la anulación de la factura de cada aplicación del saldo a
 * favor de la rebaja (`credit_application_id`, una por aplicación). La inserta la
 * transacción del origen; la nota se crea aparte (`processCreditNoteRequest`),
 * así que nunca impide ni deshace pagos, devoluciones ni ajustes. Espera
 * (`pending`) mientras la factura no esté aceptada por la DIAN. `not_needed`: no
 * hay nada que acreditar (p. ej. la factura fue rechazada). Solo cambian el
 * estado (una vez), la factura, los intentos (hacia arriba), el último error y
 * las fechas (trigger). Nunca se borra.
 */
export const creditNoteRequests = mysqlTable(
  "credit_note_requests",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    origin: mysqlEnum("origin", CREDIT_NOTE_ORIGINS).notNull(),
    /** Pago de la factura que se acredita. */
    paymentId: uuid("payment_id").notNull(),
    /** Ajuste de origen: la reversión del pago o la rebaja. */
    adjustmentId: uuid("adjustment_id"),
    /** Devolución de saldo a favor de origen. */
    refundMovementId: uuid("refund_movement_id"),
    /**
     * `application_reversal`: aplicación del saldo a favor de la rebaja cuya factura
     * se anula (`paymentId` es el pago revertido). Una solicitud por aplicación.
     */
    creditApplicationId: uuid("credit_application_id"),
    /** `reservation_refund`: la devolución registrada del pago de la reserva. Una solicitud por devolución. */
    reservationRefundId: uuid("reservation_refund_id"),
    /** Factura que se acredita; en la reversión y la devolución se fija al procesar. */
    invoiceId: uuid("invoice_id"),
    /** Motivo de la rebaja (obligatorio en `manual_adjustment`): va en la nota. */
    reason: varchar("reason", { length: 500 }),
    status: mysqlEnum("status", CREDIT_NOTE_REQUEST_STATUSES).notNull().default("pending"),
    attempts: int("attempts", { unsigned: true }).notNull().default(0),
    /** Motivo del último fallo o de la espera, sin datos personales. */
    lastError: varchar("last_error", { length: 1000 }),
    /** Null si la crea un proceso del sistema (reversión del webhook). */
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    lastAttemptAt: utcDatetime("last_attempt_at"),
    processedAt: utcDatetime("processed_at"),
  },
  (t) => [
    unique("credit_note_requests_adjustment_unique").on(t.adjustmentId),
    unique("credit_note_requests_refund_unique").on(t.refundMovementId),
    unique("credit_note_requests_application_unique").on(t.creditApplicationId),
    unique("credit_note_requests_reservation_refund_unique").on(t.reservationRefundId),
    foreignKey({
      name: "credit_note_requests_reservation_refund_fk",
      columns: [t.projectId, t.lotId, t.reservationRefundId],
      foreignColumns: [reservationRefunds.projectId, reservationRefunds.lotId, reservationRefunds.id],
    }),
    unique("credit_note_requests_project_id_unique").on(t.projectId, t.id),
    foreignKey({
      name: "credit_note_requests_payment_fk",
      columns: [t.projectId, t.lotId, t.paymentId],
      foreignColumns: [payments.projectId, payments.lotId, payments.id],
    }),
    foreignKey({
      name: "credit_note_requests_adjustment_fk",
      columns: [t.projectId, t.lotId, t.adjustmentId],
      foreignColumns: [adjustments.projectId, adjustments.lotId, adjustments.id],
    }),
    foreignKey({
      name: "credit_note_requests_refund_fk",
      columns: [t.projectId, t.lotId, t.refundMovementId],
      foreignColumns: [lotCreditMovements.projectId, lotCreditMovements.lotId, lotCreditMovements.id],
    }),
    foreignKey({
      name: "credit_note_requests_application_fk",
      columns: [t.projectId, t.lotId, t.creditApplicationId],
      foreignColumns: [lotCreditMovements.projectId, lotCreditMovements.lotId, lotCreditMovements.id],
    }),
    foreignKey({
      name: "credit_note_requests_invoice_fk",
      columns: [t.projectId, t.invoiceId, t.paymentId],
      foreignColumns: [invoices.projectId, invoices.id, invoices.paymentId],
    }),
    check(
      "credit_note_requests_origin_fields",
      sql`case ${t.origin}
        when 'payment_reversal' then ${t.adjustmentId} is not null and ${t.refundMovementId} is null and ${t.creditApplicationId} is null
          and ${t.reservationRefundId} is null
        when 'credit_refund' then ${t.refundMovementId} is not null and ${t.adjustmentId} is null and ${t.creditApplicationId} is null
          and ${t.reservationRefundId} is null
        when 'application_reversal' then ${t.creditApplicationId} is not null and ${t.adjustmentId} is null
          and ${t.refundMovementId} is null and ${t.invoiceId} is null and ${t.reservationRefundId} is null
        when 'reservation_refund' then ${t.reservationRefundId} is not null and ${t.adjustmentId} is null
          and ${t.refundMovementId} is null and ${t.creditApplicationId} is null and ${t.createdBy} is not null
        else ${t.adjustmentId} is not null and ${t.refundMovementId} is null and ${t.invoiceId} is not null
          and ${t.reason} is not null and ${t.createdBy} is not null and ${t.creditApplicationId} is null
          and ${t.reservationRefundId} is null end`,
    ),
    check("credit_note_requests_reason_present", sql`${t.reason} is null or char_length(trim(${t.reason})) > 0`),
    check("credit_note_requests_processed", sql`(${t.status} = 'pending') = (${t.processedAt} is null)`),
    index("credit_note_requests_status_idx").on(t.status, t.createdAt),
  ],
);

/** Lo que la rebaja del panel acredita de cada línea de la factura. Inmutable. */
export const creditNoteRequestLines = mysqlTable(
  "credit_note_request_lines",
  {
    projectId: uuid("project_id").notNull(),
    requestId: uuid("request_id").notNull(),
    invoiceId: uuid("invoice_id").notNull(),
    invoiceLineId: uuid("invoice_line_id").notNull(),
    /** Pesos COP enteros, IVA incluido. */
    amount: cop("amount"),
  },
  (t) => [
    primaryKey({ columns: [t.requestId, t.invoiceLineId] }),
    foreignKey({
      name: "credit_note_request_lines_request_fk",
      columns: [t.projectId, t.requestId],
      foreignColumns: [creditNoteRequests.projectId, creditNoteRequests.id],
    }),
    foreignKey({
      name: "credit_note_request_lines_invoice_line_fk",
      columns: [t.projectId, t.invoiceId, t.invoiceLineId],
      foreignColumns: [invoiceLines.projectId, invoiceLines.invoiceId, invoiceLines.id],
    }),
    check("credit_note_request_lines_amount_positive", sql`${t.amount} > 0`),
  ],
);

/**
 * Consecutivo propio de las notas crédito del emisor, por prefijo. El anexo no
 * exige resolución de numeración para las notas (CAD05: prefijo + consecutivo).
 * Solo sube (trigger), dentro de la transacción que crea la nota: sin huecos.
 */
export const creditNoteNumbering = mysqlTable(
  "credit_note_numbering",
  {
    prefix: varchar("prefix", { length: 4 }).primaryKey(),
    lastValue: bigint("last_value", { mode: "number" }).notNull(),
  },
  (t) => [
    check("credit_note_numbering_prefix_format", sql`${t.prefix} regexp '(?-i)^[A-Z0-9]{1,4}$'`),
    check("credit_note_numbering_positive", sql`${t.lastValue} >= 1`),
  ],
);

/**
 * Nota crédito electrónica sobre una factura aceptada por la DIAN (anexo 1.9,
 * CustomizationID 20). Una por solicitud y factura. Solo cambian `dian_status`,
 * `cude` (una vez) y la fecha de emisión (de NULL a un valor, al firmar) (trigger).
 */
export const creditNotes = mysqlTable(
  "credit_notes",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    /** Factura de referencia (`cac:BillingReference`). */
    invoiceId: uuid("invoice_id").notNull(),
    requestId: uuid("request_id").notNull(),
    origin: mysqlEnum("origin", CREDIT_NOTE_ORIGINS).notNull(),
    /** Concepto de corrección (tabla 13.2.4). */
    correctionCode: mysqlEnum("correction_code", CREDIT_NOTE_CORRECTION_CODES).notNull(),
    /** Texto de la nota (`cbc:Note`), sin datos personales. */
    note: varchar("note", { length: 500 }).notNull(),
    prefix: prefix(),
    number: bigint("number", { mode: "number" }).notNull(),
    /** Emisión: vacía en el borrador, se fija una sola vez al firmar (CAD09e). */
    issueDate: date("issue_date", { mode: "string" }),
    issuedAt: utcDatetime("issued_at"),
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
    unique("credit_notes_request_invoice_unique").on(t.requestId, t.invoiceId),
    unique("credit_notes_project_id_unique").on(t.projectId, t.id),
    unique("credit_notes_project_id_invoice_unique").on(t.projectId, t.id, t.invoiceId),
    foreignKey({
      name: "credit_notes_invoice_fk",
      columns: [t.projectId, t.lotId, t.invoiceId],
      foreignColumns: [invoices.projectId, invoices.lotId, invoices.id],
    }),
    foreignKey({
      name: "credit_notes_request_fk",
      columns: [t.projectId, t.requestId],
      foreignColumns: [creditNoteRequests.projectId, creditNoteRequests.id],
    }),
    check("credit_notes_amounts", sql`${t.subtotal} >= 0 and ${t.vat} >= 0 and ${t.total} = ${t.subtotal} + ${t.vat} and ${t.total} > 0`),
    check("credit_notes_number_positive", sql`${t.number} > 0`),
    check("credit_notes_prefix_format", sql`${t.prefix} regexp '(?-i)^[A-Z0-9]{1,4}$'`),
    check("credit_notes_note_present", sql`char_length(trim(${t.note})) > 0`),
    check(
      "credit_notes_issue_consistent",
      sql`(${t.issueDate} is null) = (${t.issuedAt} is null) and (${t.issuedAt} is null or ${t.issueDate} = cast(${t.issuedAt} - interval 5 hour as date))`,
    ),
    check("credit_notes_cude_format", sql`${t.cude} is null or ${t.cude} regexp '(?-i)^[0-9a-f]{96}$'`),
    check("credit_notes_draft_without_cude", sql`(${t.dianStatus} = 'draft') = (${t.cude} is null)`),
    check("credit_notes_signed_issued", sql`${t.dianStatus} = 'draft' or ${t.issuedAt} is not null`),
    index("credit_notes_dian_status_idx").on(t.dianStatus, t.createdAt),
  ],
);

/**
 * Línea de una nota crédito: lo que acredita de una línea de su factura (con el
 * mismo concepto y texto). Inmutable. Lo acreditado de una línea nunca supera su
 * total (se comprueba bajo bloqueo de la factura en el servicio).
 */
export const creditNoteLines = mysqlTable(
  "credit_note_lines",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    creditNoteId: uuid("credit_note_id").notNull(),
    invoiceId: uuid("invoice_id").notNull(),
    invoiceLineId: uuid("invoice_line_id").notNull(),
    lineNumber: smallint("line_number").notNull(),
    concept: mysqlEnum("concept", INVOICE_LINE_CONCEPTS).notNull(),
    description: varchar("description", { length: 300 }).notNull(),
    base: cop("base"),
    vatRatePct: ratePct("vat_rate_pct").notNull(),
    vat: cop("vat"),
    total: cop("total"),
  },
  (t) => [
    unique("credit_note_lines_note_line_unique").on(t.creditNoteId, t.lineNumber),
    unique("credit_note_lines_note_invoice_line_unique").on(t.creditNoteId, t.invoiceLineId),
    foreignKey({
      name: "credit_note_lines_note_fk",
      columns: [t.projectId, t.creditNoteId, t.invoiceId],
      foreignColumns: [creditNotes.projectId, creditNotes.id, creditNotes.invoiceId],
    }),
    foreignKey({
      name: "credit_note_lines_invoice_line_fk",
      columns: [t.projectId, t.invoiceId, t.invoiceLineId],
      foreignColumns: [invoiceLines.projectId, invoiceLines.invoiceId, invoiceLines.id],
    }),
    check("credit_note_lines_amounts", sql`${t.base} >= 0 and ${t.vat} >= 0 and ${t.total} = ${t.base} + ${t.vat} and ${t.total} > 0`),
    check("credit_note_lines_rate_range", sql`${t.vatRatePct} >= 0 and ${t.vatRatePct} <= 100`),
    check("credit_note_lines_line_positive", sql`${t.lineNumber} > 0`),
    check("credit_note_lines_description_present", sql`char_length(trim(${t.description})) > 0`),
    index("credit_note_lines_invoice_line_idx").on(t.projectId, t.invoiceLineId),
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
    /**
     * Solo en el AttachedDocument: su nombre (anexo 6.5.7, `ad` + NIT + 000 + año +
     * consecutivo). El PDF y el ZIP para el adquiriente llevan el mismo nombre.
     */
    fileName: varchar("file_name", { length: 40 }),
    /** 1 en el XML firmado: con `invoice_id`, un solo XML firmado por factura. */
    signedMarker: tinyint("signed_marker").generatedAlwaysAs(sql`case when kind = 'signed_xml' then 1 end`, {
      mode: "stored",
    }),
    /** 1 en el AttachedDocument: uno solo por factura. */
    attachedMarker: tinyint("attached_marker").generatedAlwaysAs(sql`case when kind = 'attached_document' then 1 end`, {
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
    unique("invoice_documents_attached_unique").on(t.invoiceId, t.attachedMarker),
    unique("invoice_documents_file_name_unique").on(t.fileName),
    check("invoice_documents_sha256", sql`${t.sha256} = sha2(${t.content}, 256)`),
    check(
      "invoice_documents_file_name",
      sql`(${t.kind} = 'attached_document') = (${t.fileName} is not null) and (${t.fileName} is null or ${t.fileName} regexp '(?-i)^ad[0-9]{15}[0-9A-F]{8}[.]xml$')`,
    ),
  ],
);

export const CREDIT_NOTE_DOCUMENT_KINDS = ["signed_xml", "application_response", "attached_document"] as const;

/** Documentos de una nota crédito: el XML firmado, la respuesta de la DIAN y el AttachedDocument. Solo inserción (triggers). */
export const creditNoteDocuments = mysqlTable(
  "credit_note_documents",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    creditNoteId: uuid("credit_note_id").notNull(),
    kind: mysqlEnum("kind", CREDIT_NOTE_DOCUMENT_KINDS).notNull(),
    content: mediumtext("content").notNull(),
    sha256: char("sha256", { length: 64 }).notNull(),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    /**
     * Solo en el AttachedDocument: su nombre (anexo 6.5.7, `ad` + NIT + 000 + año +
     * consecutivo). El PDF y el ZIP para el adquiriente llevan el mismo nombre.
     */
    fileName: varchar("file_name", { length: 40 }),
    signedMarker: tinyint("signed_marker").generatedAlwaysAs(sql`case when kind = 'signed_xml' then 1 end`, {
      mode: "stored",
    }),
    attachedMarker: tinyint("attached_marker").generatedAlwaysAs(sql`case when kind = 'attached_document' then 1 end`, {
      mode: "stored",
    }),
  },
  (t) => [
    foreignKey({
      name: "credit_note_documents_note_fk",
      columns: [t.projectId, t.creditNoteId],
      foreignColumns: [creditNotes.projectId, creditNotes.id],
    }),
    unique("credit_note_documents_signed_unique").on(t.creditNoteId, t.signedMarker),
    unique("credit_note_documents_attached_unique").on(t.creditNoteId, t.attachedMarker),
    unique("credit_note_documents_file_name_unique").on(t.fileName),
    check("credit_note_documents_sha256", sql`${t.sha256} = sha2(${t.content}, 256)`),
    check(
      "credit_note_documents_file_name",
      sql`(${t.kind} = 'attached_document') = (${t.fileName} is not null) and (${t.fileName} is null or ${t.fileName} regexp '(?-i)^ad[0-9]{15}[0-9A-F]{8}[.]xml$')`,
    ),
  ],
);

/**
 * Prefijo del nombre del XML por tipo de documento (anexo 6.5.7): `fv` factura,
 * `nc` nota crédito, `ad` AttachedDocument (contenedor para el adquiriente).
 */
export const DIAN_FILE_DOCUMENT_TYPES = ["fv", "nc", "ad"] as const;

/**
 * Consecutivo anual de los archivos enviados a la DIAN por emisor y tipo de
 * documento (`dddddddd` del nombre del XML y del ZIP, anexo 6.5.7-6.5.8; los
 * ejemplos del anexo numeran aparte cada tipo): empieza en 1 cada 1 de enero. No
 * es un dato de un proyecto sino del emisor (su NIT). Solo sube (trigger de la
 * migración 0009) y nunca se borra.
 */
export const dianFileSequences = mysqlTable(
  "dian_file_sequences",
  {
    /** NIT del emisor sin DV. */
    issuerNit: varchar("issuer_nit", { length: 10 }).notNull(),
    documentType: mysqlEnum("document_type", DIAN_FILE_DOCUMENT_TYPES).notNull().default("fv"),
    year: smallint("year").notNull(),
    lastValue: int("last_value", { unsigned: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.issuerNit, t.documentType, t.year] }),
    check("dian_file_sequences_range", sql`${t.lastValue} between 1 and 4294967295`),
  ],
);

export const DELIVERY_DOCUMENT_KINDS = ["invoice", "credit_note"] as const;
export const DELIVERY_STATUSES = ["pending_delivery", "delivered"] as const;

/**
 * Entrega al adquiriente de una factura o nota crédito aceptada: el ZIP con su
 * AttachedDocument y su PDF. Una por documento. Queda en `pending_delivery` hasta
 * que un proveedor (`InvoiceDelivery`) la entrega; en desarrollo, una carpeta
 * local. Solo cambian el estado (una vez, a `delivered`), el canal, los
 * intentos (hacia arriba), el último error y las fechas (trigger). Nunca se borra.
 */
export const documentDeliveries = mysqlTable(
  "document_deliveries",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    documentKind: mysqlEnum("document_kind", DELIVERY_DOCUMENT_KINDS).notNull(),
    invoiceId: uuid("invoice_id"),
    creditNoteId: uuid("credit_note_id"),
    status: mysqlEnum("status", DELIVERY_STATUSES).notNull().default("pending_delivery"),
    /** Proveedor que la entregó (`local_dev` en desarrollo). */
    channel: varchar("channel", { length: 40 }),
    attempts: int("attempts", { unsigned: true }).notNull().default(0),
    /** Motivo del último fallo, sin datos personales. */
    lastError: varchar("last_error", { length: 1000 }),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    lastAttemptAt: utcDatetime("last_attempt_at"),
    deliveredAt: utcDatetime("delivered_at"),
  },
  (t) => [
    unique("document_deliveries_invoice_unique").on(t.invoiceId),
    unique("document_deliveries_credit_note_unique").on(t.creditNoteId),
    foreignKey({
      name: "document_deliveries_invoice_fk",
      columns: [t.projectId, t.lotId, t.invoiceId],
      foreignColumns: [invoices.projectId, invoices.lotId, invoices.id],
    }),
    foreignKey({
      name: "document_deliveries_credit_note_fk",
      columns: [t.projectId, t.creditNoteId],
      foreignColumns: [creditNotes.projectId, creditNotes.id],
    }),
    check(
      "document_deliveries_document",
      sql`case ${t.documentKind} when 'invoice' then ${t.invoiceId} is not null and ${t.creditNoteId} is null
        else ${t.creditNoteId} is not null and ${t.invoiceId} is null end`,
    ),
    check(
      "document_deliveries_delivered",
      sql`(${t.status} = 'delivered') = (${t.deliveredAt} is not null) and (${t.status} = 'delivered') = (${t.channel} is not null)`,
    ),
    index("document_deliveries_status_idx").on(t.status, t.createdAt),
  ],
);
