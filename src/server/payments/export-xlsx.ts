import "server-only";

import writeXlsxFile, { type Cell, type Row } from "write-excel-file/node";

import { ADJUSTMENT_KIND_LABELS } from "@/config/adjustments";
import { FEE_CONCEPT_LABELS } from "@/config/fees";
import { PAYMENT_RECORD_STATUS_LABELS } from "@/config/payments";

import type { PaymentsExport } from "./records";

/** Pesos enteros con formato `$1.234.567` (Excel usa el separador de miles de su idioma). */
const COP_FORMAT = "$#,##0";
const DATE_FORMAT = "yyyy-mm-dd hh:mm";

/** Colombia no tiene horario de verano: la hora de Bogotá es siempre UTC−5. */
const BOGOTA_OFFSET_MS = 5 * 60 * 60 * 1000;

/** Excel no guarda zona horaria: se escribe la hora local de Bogotá. */
const bogotaDate = (date: Date): Cell => ({ value: new Date(date.getTime() - BOGOTA_OFFSET_MS), type: Date, format: DATE_FORMAT });
const cop = (amount: number): Cell => ({ value: amount, type: Number, format: COP_FORMAT });
const text = (value: string | null): Cell => (value === null ? null : { value, type: String });
const header = (titles: string[]): Row => titles.map((value) => ({ value, fontWeight: "bold" as const }));

/** `2026-12-01` → `2026-12`. */
const period = (day: string) => day.slice(0, 7);

const MOVEMENT_LABELS = { application: "Aplicación", refund: "Devolución", cancellation: "Anulación" } as const;
const REFUND_METHOD_LABELS = { bank_transfer: "Transferencia bancaria", other: "Otro" } as const;

/**
 * Libro para el contador: «Pagos», una línea por cuota imputada (más una de
 * saldo a favor si lo hubo, una «Reserva · zona» si pagó una reserva, o una
 * sin imputación si el pago no se aplicó),
 * «Ajustes y anulaciones» y «Movimientos de saldo a favor» (decisiones de la
 * administración: no son pagos recibidos; una aplicación lleva una línea por
 * cuota). Manzana y Lote son los actuales; en «Pagos», la última columna, los
 * del comprobante al emitirse. Sin cédulas ni teléfonos.
 */
export async function buildPaymentsWorkbook(data: PaymentsExport): Promise<Buffer> {
  const paymentRows: Row[] = [];
  for (const { record, allocations, receiptLot } of data.lines) {
    const common: Cell[] = [
      bogotaDate(record.date),
      text(record.blockNumber),
      text(record.lotNumber),
      text(record.residentName),
      text(record.reference),
      text(record.transactionId),
      record.receiptNumber === null ? null : { value: record.receiptNumber, type: Number },
      text(PAYMENT_RECORD_STATUS_LABELS[record.status]),
    ];
    // Al final de cada fila: manzana y lote del comprobante (los de su emisión).
    const reversal = text(record.reversalId);
    const issued = text(receiptLot);
    for (const a of allocations) {
      paymentRows.push([
        ...common,
        text(`${FEE_CONCEPT_LABELS[a.kind]} ${period(a.period)}`),
        cop(a.interest),
        cop(a.capital),
        cop(0),
        cop(a.interest + a.capital),
        reversal,
        issued,
      ]);
    }
    if (record.credit > 0) {
      paymentRows.push([...common, text("Saldo a favor"), cop(0), cop(0), cop(record.credit), cop(record.credit), reversal, issued]);
    }
    // Pago de una reserva: concepto propio, sin intereses, capital ni saldo a favor; su valor va en el total.
    if (record.reservation > 0) {
      const concept = record.zoneName ? `Reserva · ${record.zoneName}` : "Reserva";
      paymentRows.push([...common, text(concept), cop(0), cop(0), cop(0), cop(record.reservation), reversal, issued]);
    }
    if (allocations.length === 0 && record.credit === 0 && record.reservation === 0) {
      paymentRows.push([...common, text("Sin imputación"), cop(0), cop(0), cop(0), cop(0), reversal, issued]);
    }
  }

  const adjustmentRows: Row[] = data.adjustments.map((a) => [
    bogotaDate(a.createdAt),
    text(a.blockNumber),
    text(a.lotNumber),
    text(a.kind === "payment_reversal" ? "Anulación de pago" : ADJUSTMENT_KIND_LABELS[a.kind]),
    text(a.reference),
    a.receiptNumber === null ? null : { value: a.receiptNumber, type: Number },
    text(a.reason),
    a.reversedInterest === null ? null : cop(a.reversedInterest),
    a.reversedCapital === null ? null : cop(a.reversedCapital),
    a.reversedCredit === null ? null : cop(a.reversedCredit),
    cop(a.amount),
    text(a.id),
    text(a.receiptLot),
  ]);

  const movementRows: Row[] = data.creditMovements.flatMap((m) => {
    const common: Cell[] = [bogotaDate(m.createdAt), text(m.blockNumber), text(m.lotNumber), text(MOVEMENT_LABELS[m.kind]), cop(m.amount)];
    const tail: Cell[] = [
      text(m.refundMethod === null ? null : REFUND_METHOD_LABELS[m.refundMethod]),
      text(m.refundedOn),
      text(m.refundReference),
      text(m.cancelledMovementId === null ? null : `${m.cancelledKind ? MOVEMENT_LABELS[m.cancelledKind] : "Movimiento"} ${m.cancelledMovementId}`),
      text(m.id),
    ];
    if (m.applications.length === 0) return [[...common, null, null, null, ...tail]];
    return m.applications.map((a): Row => [
      ...common,
      text(`${FEE_CONCEPT_LABELS[a.kind]} ${period(a.period)}`),
      cop(a.interest),
      cop(a.capital),
      ...tail,
    ]);
  });

  const file = await writeXlsxFile([
    {
      sheet: "Pagos",
      data: [
        header([
          "Fecha",
          "Manzana",
          "Lote",
          "Residente",
          "Referencia",
          "Transacción Wompi",
          "Comprobante",
          "Estado",
          "Concepto",
          "Intereses",
          "Capital",
          "Saldo a favor",
          "Total",
          "Ajuste de reversión",
          "Manzana y lote del comprobante",
        ]),
        ...paymentRows,
      ],
      columns: [18, 10, 8, 28, 18, 24, 12, 20, 28, 14, 14, 14, 14, 38, 16].map((width) => ({ width })),
      stickyRowsCount: 1,
    },
    {
      sheet: "Ajustes y anulaciones",
      data: [
        header([
          "Fecha",
          "Manzana",
          "Lote",
          "Tipo",
          "Referencia del pago",
          "Comprobante anulado",
          "Motivo",
          "Intereses revertidos",
          "Capital revertido",
          "Saldo a favor revertido",
          "Monto",
          "Id del ajuste",
          "Manzana y lote del comprobante",
        ]),
        ...adjustmentRows,
      ],
      columns: [18, 10, 8, 18, 18, 14, 44, 16, 16, 18, 14, 38, 16].map((width) => ({ width })),
      stickyRowsCount: 1,
    },
    {
      sheet: "Movimientos de saldo a favor",
      data: [
        header([
          "Fecha",
          "Manzana",
          "Lote",
          "Tipo",
          "Importe",
          "Cuota",
          "Intereses",
          "Capital",
          "Medio de la devolución",
          "Fecha de la devolución",
          "Referencia de la devolución",
          "Movimiento anulado",
          "Id del movimiento",
        ]),
        ...movementRows,
      ],
      columns: [18, 10, 8, 14, 14, 26, 14, 14, 22, 18, 24, 50, 38].map((width) => ({ width })),
      stickyRowsCount: 1,
    },
  ]).toBuffer();
  return file;
}
