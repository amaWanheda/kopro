import "server-only";

import { readFileSync } from "node:fs";
import path from "node:path";

import PDFDocument from "pdfkit";

import type { Brand } from "@/config/brand";
import { LOT_STATUS_LABELS } from "@/config/lots";
import { formatDate, formatDay, formatPeriodDay } from "@/lib/dates";
import { feeLabel } from "@/lib/fee-label";
import { formatCOP } from "@/lib/money";

import type { AccountStatement, StatementFee } from "./account-statement";

/**
 * PDF del estado de cuenta, con pdfkit y sin navegador: tamaño carta, marca
 * (logo, colores y fuentes) desde la configuración de marca y paginado. No
 * comparte código con el PDF de las facturas (`invoicing/pdf/render-pdf.ts`).
 */

export const STATEMENT_DISCLAIMER = "Documento informativo. No es una factura electrónica ni un paz y salvo.";

const PAGE = { width: 612, height: 792, margin: 40 } as const; // Carta.
const FOOTER_HEIGHT = 40;
const GRAY = "#4B5563";
const LIGHT = "#E5E7EB";
const INK = "#111827";

type Doc = InstanceType<typeof PDFDocument>;
type Column = { label: string; width: number; align: "left" | "right" };
type Cell = { text: string; strong?: boolean; sub?: string };

/** `2026-12` → `Diciembre de 2026`. */
const monthLabel = (month: string) => formatPeriodDay(`${month}-01`);

export function statementFileName(statement: AccountStatement): string {
  const { lot, asOf } = statement;
  const safe = (part: string) => part.replace(/[^0-9A-Za-z]/g, "");
  return `estado-de-cuenta-mz${safe(lot.blockNumber)}-lote${safe(lot.lotNumber)}-${asOf}.pdf`;
}

export async function renderStatementPdf(statement: AccountStatement, brand: Brand): Promise<Buffer> {
  const logo = readFileSync(path.join(process.cwd(), "public", brand.logos.compact.src));
  const lotTitle = `Manzana ${statement.lot.blockNumber} · Lote ${statement.lot.lotNumber}`;

  const doc: Doc = new PDFDocument({
    size: "LETTER",
    margin: PAGE.margin,
    bufferPages: true,
    lang: "es-CO",
    displayTitle: true,
    info: { Title: `Estado de cuenta ${lotTitle}`, Author: brand.legalName, Creator: brand.softwareName, Producer: brand.softwareName },
  });
  doc.registerFont("regular", readFileSync(path.join(process.cwd(), brand.pdfFonts.regular)));
  doc.registerFont("semibold", readFileSync(path.join(process.cwd(), brand.pdfFonts.semibold)));
  doc.registerFont("extrabold", readFileSync(path.join(process.cwd(), brand.pdfFonts.extrabold)));

  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  const left = PAGE.margin;
  const contentWidth = PAGE.width - 2 * PAGE.margin;
  const bottom = PAGE.height - PAGE.margin - FOOTER_HEIGHT;

  const newPage = () => {
    doc.addPage();
    doc.y = PAGE.margin;
  };
  const ensureSpace = (height: number) => {
    if (doc.y + height > bottom) newPage();
  };

  // Encabezado: marca, título y datos del lote.
  doc.image(logo, left, PAGE.margin, { fit: [56, 56] });
  doc.font("extrabold").fontSize(13).fillColor(brand.colors.accent).text(brand.name, left + 68, PAGE.margin + 2, { width: 280 });
  doc.font("regular").fontSize(8.5).fillColor(GRAY).text(brand.slogan, { width: 280 });

  const boxWidth = 190;
  const boxX = left + contentWidth - boxWidth;
  doc.roundedRect(boxX, PAGE.margin, boxWidth, 56, 6).fill(brand.colors.primary);
  doc.font("semibold").fontSize(9).fillColor("#FFFFFF").text("ESTADO DE CUENTA", boxX + 12, PAGE.margin + 11, { width: boxWidth - 24 });
  doc.font("regular").fontSize(8.5).text(`Corte al ${formatDay(statement.asOf)}`, boxX + 12, PAGE.margin + 27, { width: boxWidth - 24 });
  doc.text(`${monthLabel(statement.period.from)} a ${monthLabel(statement.period.to).toLowerCase()}`, { width: boxWidth - 24 });
  doc.y = PAGE.margin + 70;

  const field = (label: string, value: string) => {
    const y = doc.y;
    doc.font("semibold").fontSize(8.5).fillColor(GRAY).text(label, left, y, { width: 110 });
    doc.font("regular").fillColor(INK).text(value, left + 115, y, { width: contentWidth - 115 });
    doc.y = Math.max(doc.y, y + 12) + 1;
  };
  field("Proyecto", statement.projectName);
  field("Lote", `${lotTitle} · ${LOT_STATUS_LABELS[statement.lot.status]}`);
  field(statement.residentNames.length > 1 ? "Residentes" : "Residente", statement.residentNames.join(", ") || "Sin residente");
  doc.y += 8;

  // Resumen a la fecha de corte.
  const summary = [
    ["Capital pendiente", statement.summary.capital],
    ["Mora", statement.summary.interest],
    ["Total a pagar hoy", statement.summary.total],
    ["Saldo a favor disponible", statement.summary.credit],
  ] as const;
  const cardWidth = (contentWidth - 3 * 8) / 4;
  const cardY = doc.y;
  summary.forEach(([label, value], index) => {
    const x = left + index * (cardWidth + 8);
    const strong = index === 2;
    doc.roundedRect(x, cardY, cardWidth, 44, 5).fill(strong ? brand.colors.accent : "#F3F4F6");
    doc.font("semibold").fontSize(7.5).fillColor(strong ? "#FFFFFF" : GRAY).text(label, x + 8, cardY + 8, { width: cardWidth - 16 });
    doc.font("extrabold").fontSize(11).fillColor(strong ? "#FFFFFF" : INK).text(formatCOP(value), x + 8, cardY + 23, { width: cardWidth - 16 });
  });
  doc.y = cardY + 52;
  doc
    .font("regular")
    .fontSize(7.5)
    .fillColor(GRAY)
    .text("El total incluye las cuotas vencidas con su mora y las que ya se pueden pagar. El saldo a favor no lo descuenta: la administración decide cómo aplicarlo.", left, doc.y, { width: contentWidth });
  doc.y += 10;

  const heading = (text: string, note?: string) => {
    ensureSpace(60);
    doc.font("semibold").fontSize(10).fillColor(brand.colors.accent).text(text, left, doc.y, { width: contentWidth });
    doc.moveTo(left, doc.y + 2).lineTo(left + contentWidth, doc.y + 2).lineWidth(0.6).strokeColor(brand.colors.primary).stroke();
    doc.y += 6;
    if (note) {
      doc.font("regular").fontSize(7.5).fillColor(GRAY).text(note, left, doc.y, { width: contentWidth });
      doc.y += 4;
    }
  };

  const table = (columns: readonly Column[], rows: readonly Cell[][], empty: string) => {
    if (rows.length === 0) {
      doc.font("regular").fontSize(8).fillColor(GRAY).text(empty, left, doc.y, { width: contentWidth });
      doc.y += 10;
      return;
    }
    const header = () => {
      ensureSpace(36);
      const y = doc.y;
      doc.rect(left, y, contentWidth, 16).fill(brand.colors.accent);
      let x = left;
      doc.font("semibold").fontSize(7.5).fillColor("#FFFFFF");
      for (const col of columns) {
        doc.text(col.label, x + 4, y + 4.5, { width: col.width - 8, align: col.align });
        x += col.width;
      }
      doc.y = y + 19;
    };
    header();
    for (const row of rows) {
      doc.fontSize(7.5);
      const height =
        Math.max(
          ...row.map((cell, i) => {
            const width = columns[i]!.width - 8;
            doc.font(cell.strong ? "semibold" : "regular").fontSize(7.5);
            const main = doc.heightOfString(cell.text, { width });
            doc.font("regular").fontSize(6.5);
            return main + (cell.sub ? doc.heightOfString(cell.sub, { width }) + 1 : 0);
          }),
          9,
        ) + 6;
      if (doc.y + height > bottom) {
        newPage();
        header();
      }
      const y = doc.y;
      let x = left;
      row.forEach((cell, i) => {
        const col = columns[i]!;
        doc.font(cell.strong ? "semibold" : "regular").fontSize(7.5).fillColor(INK);
        doc.text(cell.text, x + 4, y + 2, { width: col.width - 8, align: col.align });
        if (cell.sub) doc.font("regular").fontSize(6.5).fillColor(GRAY).text(cell.sub, x + 4, doc.y + 1, { width: col.width - 8, align: col.align });
        x += col.width;
      });
      doc.moveTo(left, y + height).lineTo(left + contentWidth, y + height).lineWidth(0.5).strokeColor(LIGHT).stroke();
      doc.y = y + height + 2;
    }
    doc.y += 8;
  };

  const feeColumns: Column[] = [
    { label: "Concepto", width: 172, align: "left" },
    { label: "Valor", width: 62, align: "right" },
    { label: "Ajustes", width: 58, align: "right" },
    { label: "Mora causada", width: 62, align: "right" },
    { label: "Pagado", width: 89, align: "right" },
    { label: "Pendiente", width: contentWidth - 172 - 62 - 58 - 62 - 89, align: "right" },
  ];
  const feeRow = (fee: StatementFee): Cell[] => {
    const details = [
      fee.reason ? `Motivo: ${fee.reason}` : null,
      fee.note ? `Nota: ${fee.note}` : null,
      fee.beforePeriod ? "Anterior al periodo, con saldo pendiente" : null,
    ].filter((d): d is string => d !== null);
    const pending = fee.pendingCapital + fee.pendingInterest;
    return [
      { text: feeLabel(fee), strong: true, ...(details.length ? { sub: details.join("\n") } : {}) },
      { text: formatCOP(fee.amount) },
      { text: formatCOP(fee.adjustments) },
      { text: formatCOP(fee.accruedInterest) },
      { text: formatCOP(fee.paid), ...(fee.creditApplied > 0 ? { sub: `Saldo a favor: ${formatCOP(fee.creditApplied)}` } : {}) },
      { text: formatCOP(pending), strong: true, ...(pending > 0 ? { sub: `Mora ${formatCOP(fee.pendingInterest)}` } : {}) },
    ];
  };

  heading("Cuotas y multas", "Del periodo, más las anteriores que aún deben algo. Valores a la fecha de corte.");
  table(feeColumns, statement.fees.map(feeRow), "No hay cuotas en el periodo.");

  if (statement.upcoming.length > 0) {
    heading("Próximas cuotas", "Ya generadas, aún no se cobran: no suman al total a pagar hoy.");
    table(feeColumns, statement.upcoming.map(feeRow), "");
  }

  heading("Pagos", `Pagos aplicados en el periodo: ${formatCOP(statement.paymentsTotal)}. Los anulados no suman.`);
  table(
    [
      { label: "Fecha", width: 90, align: "left" },
      { label: "Referencia", width: 170, align: "left" },
      { label: "Comprobante", width: 80, align: "left" },
      { label: "Valor", width: 92, align: "right" },
      { label: "Estado", width: contentWidth - 90 - 170 - 80 - 92, align: "left" },
    ],
    statement.payments.map((p) => [
      { text: formatDate(p.date) },
      { text: p.reference, ...(p.credit > 0 ? { sub: `Saldo a favor: ${formatCOP(p.credit)}` } : {}) },
      { text: p.receiptNumber === null ? "—" : `No. ${p.receiptNumber}` },
      { text: p.status === "reversed" ? `(${formatCOP(p.amount)})` : formatCOP(p.amount), strong: p.status === "applied" },
      { text: p.status === "reversed" ? "Anulado" : "Aplicado", ...(p.reversalReason ? { sub: p.reversalReason } : {}) },
    ]),
    "No hay pagos en el periodo.",
  );

  if (statement.reservationPayments.length > 0) {
    heading(
      "Pagos de reservas",
      `Aplicados en el periodo: ${formatCOP(statement.reservationPaymentsTotal)}. No cambian los saldos de las cuotas; los anulados no suman.`,
    );
    table(
      [
        { label: "Fecha", width: 90, align: "left" },
        { label: "Reserva", width: 170, align: "left" },
        { label: "Comprobante", width: 80, align: "left" },
        { label: "Valor", width: 92, align: "right" },
        { label: "Estado", width: contentWidth - 90 - 170 - 80 - 92, align: "left" },
      ],
      statement.reservationPayments.map((p) => [
        { text: formatDate(p.date) },
        { text: `Reserva · ${p.zoneName}`, sub: p.reference },
        { text: p.receiptNumber === null ? "—" : `No. ${p.receiptNumber}` },
        { text: p.status === "reversed" ? `(${formatCOP(p.amount)})` : formatCOP(p.amount), strong: p.status === "applied" },
        { text: p.status === "reversed" ? "Anulado" : "Aplicado", ...(p.reversalReason ? { sub: p.reversalReason } : {}) },
      ]),
      "",
    );
  }

  heading("Ajustes");
  table(
    [
      { label: "Fecha", width: 90, align: "left" },
      { label: "Concepto", width: 160, align: "left" },
      { label: "Motivo", width: contentWidth - 90 - 160 - 92, align: "left" },
      { label: "Valor", width: 92, align: "right" },
    ],
    statement.adjustments.map((a) => [
      { text: formatDate(a.date) },
      { text: a.fee ? feeLabel(a.fee) : `Anulación del pago ${a.paymentReference ?? ""}`.trim() },
      { text: a.reason },
      { text: formatCOP(a.amount), strong: true },
    ]),
    "No hay ajustes en el periodo.",
  );

  heading("Saldos a favor", "No se aplican solos: la administración decide si los aplica a las cuotas o los devuelve.");
  table(
    [
      { label: "Fecha", width: 70, align: "left" },
      { label: "Origen", width: 166, align: "left" },
      { label: "Valor", width: 70, align: "right" },
      { label: "Aplicado", width: 70, align: "right" },
      { label: "Devuelto", width: 70, align: "right" },
      { label: "Disponible", width: contentWidth - 70 - 166 - 70 * 3, align: "right" },
    ],
    statement.credits.map((c) => [
      { text: formatDay(c.date) },
      {
        text:
          c.origin.kind === "payment"
            ? `Excedente del pago ${c.origin.reference ?? ""}`.trim()
            : `Ajuste${c.origin.reason ? `: ${c.origin.reason}` : ""}`,
      },
      { text: formatCOP(c.amount) },
      { text: formatCOP(c.applied) },
      { text: formatCOP(c.refunded) },
      { text: formatCOP(c.available), strong: true },
    ]),
    "No hay saldos a favor en el periodo.",
  );

  // Pie en todas las páginas: aviso y paginación.
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    // El pie va dentro del margen inferior: sin esto, pdfkit abriría una página nueva al escribirlo.
    doc.page.margins.bottom = 0;
    const top = PAGE.height - PAGE.margin - FOOTER_HEIGHT + 14;
    doc.moveTo(left, top - 6).lineTo(left + contentWidth, top - 6).lineWidth(0.8).strokeColor(brand.colors.primary).stroke();
    doc.font("semibold").fontSize(7.5).fillColor(brand.colors.accent).text(STATEMENT_DISCLAIMER, left, top, { width: contentWidth - 90, lineBreak: false });
    doc
      .font("regular")
      .fontSize(7)
      .fillColor(GRAY)
      .text(`${brand.legalName} · ${lotTitle}`, left, top + 11, { width: contentWidth - 90, lineBreak: false });
    doc.text(`Página ${i - range.start + 1} de ${range.count}`, left + contentWidth - 90, top, {
      width: 90,
      align: "right",
      lineBreak: false,
    });
  }

  doc.end();
  return finished;
}
