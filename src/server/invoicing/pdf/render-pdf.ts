import { readFileSync } from "node:fs";
import path from "node:path";

import PDFDocument from "pdfkit";
import QRCode from "qrcode";

import type { Brand } from "@/config/brand";
import { formatCOP } from "@/lib/money";
import { formatNit } from "@/lib/nit";

import { PAYMENT_FORM_NAMES, PAYMENT_MEANS_NAMES } from "../ubl/codes";
import type { SignedDocumentView } from "../ubl/read-document";

/**
 * Representación gráfica (PDF) de una factura o nota crédito aceptada, con
 * pdfkit, sin navegador. Muestra lo que dice el XML firmado (`readSignedDocument`)
 * más dos datos que el XML no trae: la fecha de la resolución de numeración y el
 * motivo de la nota crédito. El código QR (anexo 11.7) va en todas las páginas y
 * mide más de 2 cm. Marca (logo, colores, fuente) desde la configuración de marca.
 */

export type PdfExtras = {
  /** Fecha de la resolución de numeración (factura). */
  resolutionDate: string | null;
  /** Motivo de la nota crédito. */
  reason: string | null;
  /** Lote del adquiriente (`Mz 1 · Lote 3`), como referencia. */
  lotLabel: string | null;
  /** Ambiente de habilitación: marca el PDF como de pruebas. */
  test: boolean;
};

const PAGE = { width: 612, height: 792, margin: 40 } as const; // Carta.
/** Alto reservado al pie de cada página (QR, CUFE, resolución, software). */
const FOOTER_HEIGHT = 150;
/** 1 cm = 28,35 pt; el anexo pide al menos 2 cm. */
const QR_SIZE = 84;
const GRAY = "#4B5563";
const LIGHT = "#E5E7EB";

const ID_TYPE_NAMES: Readonly<Record<string, string>> = { "13": "Cédula de ciudadanía", "31": "NIT" };

/** `2026-12-18` → `18/12/2026`. */
function formatDay(day: string): string {
  const [y, m, d] = day.split("-");
  return `${d}/${m}/${y}`;
}

/** `15:00:00-05:00` → `15:00:00 (UTC-05:00, hora de Colombia)`. */
function formatTime(time: string): string {
  const match = /^(\d{2}:\d{2}:\d{2})([+-]\d{2}:\d{2})$/.exec(time);
  return match ? `${match[1]} (UTC${match[2]}, hora de Colombia)` : time;
}

const pct = (value: string) => `${value.replace(/\.00$/, "").replace(".", ",")} %`;

type Doc = InstanceType<typeof PDFDocument>;

function fontPath(file: string): string {
  return path.join(process.cwd(), file);
}

export async function renderDocumentPdf(view: SignedDocumentView, extras: PdfExtras, brand: Brand): Promise<Buffer> {
  const isInvoice = view.kind === "invoice";
  const title = isInvoice ? "Factura electrónica de venta" : "Nota crédito electrónica";
  const keyLabel = isInvoice ? "CUFE" : "CUDE";
  const qrPng = await QRCode.toBuffer(view.qrContent, { type: "png", errorCorrectionLevel: "M", margin: 1, width: 400 });
  const logo = readFileSync(path.join(process.cwd(), "public", brand.logos.compact.src));

  const doc: Doc = new PDFDocument({
    size: "LETTER",
    margin: PAGE.margin,
    bufferPages: true,
    lang: "es-CO",
    displayTitle: true,
    info: { Title: `${title} ${view.number}`, Author: brand.legalName, Creator: brand.softwareName, Producer: brand.softwareName },
  });
  doc.registerFont("regular", readFileSync(fontPath(brand.pdfFonts.regular)));
  doc.registerFont("semibold", readFileSync(fontPath(brand.pdfFonts.semibold)));
  doc.registerFont("extrabold", readFileSync(fontPath(brand.pdfFonts.extrabold)));

  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  const left = PAGE.margin;
  const contentWidth = PAGE.width - 2 * PAGE.margin;
  const bottom = PAGE.height - PAGE.margin - FOOTER_HEIGHT;

  /** Pasa de página si lo que sigue no cabe antes del pie. */
  const ensureSpace = (height: number) => {
    if (doc.y + height > bottom) {
      doc.addPage();
      doc.y = PAGE.margin;
    }
  };

  // Encabezado: emisor y documento.
  const supplier = view.supplier;
  doc.image(logo, left, PAGE.margin, { fit: [64, 64] });
  doc.font("extrabold").fontSize(13).fillColor(brand.colors.accent).text(brand.name, left + 76, PAGE.margin, { width: 270 });
  doc.font("semibold").fontSize(8.5).fillColor(GRAY);
  doc.text(supplier.name, { width: 270 });
  doc.font("regular").text(`NIT ${formatNit(`${supplier.idNumber}-${supplier.dv ?? ""}`)}`, { width: 270 });
  if (supplier.address) doc.text(supplier.address, { width: 270 });
  if (supplier.email) doc.text(supplier.email, { width: 270 });
  doc.text(`Responsabilidades fiscales: ${supplier.taxLevelCode} · ${supplier.taxSchemeName}`, { width: 270 });
  const headerBottom = doc.y;

  const boxX = left + contentWidth - 200;
  doc.roundedRect(boxX, PAGE.margin, 200, 74, 6).fill(brand.colors.primary);
  doc.font("semibold").fontSize(9).fillColor("#FFFFFF").text(title.toUpperCase(), boxX + 12, PAGE.margin + 12, { width: 176 });
  doc.font("extrabold").fontSize(16).text(`No. ${view.number}`, boxX + 12, PAGE.margin + 36, { width: 176 });
  if (extras.test) {
    doc.font("semibold").fontSize(7).fillColor("#B91C1C").text("DOCUMENTO DE PRUEBAS (HABILITACIÓN DIAN): SIN VALIDEZ FISCAL", boxX, PAGE.margin + 80, { width: 200 });
  }
  doc.y = Math.max(headerBottom, PAGE.margin + 96) + 10;

  /** Bloque de dos columnas «etiqueta: valor». */
  const fields = (heading: string, rows: (readonly [string, string] | null)[]) => {
    const present = rows.filter((r): r is readonly [string, string] => r !== null);
    ensureSpace(24 + present.length * 13);
    doc.font("semibold").fontSize(9).fillColor(brand.colors.accent).text(heading, left, doc.y, { width: contentWidth });
    doc.moveTo(left, doc.y + 2).lineTo(left + contentWidth, doc.y + 2).lineWidth(0.6).strokeColor(brand.colors.primary).stroke();
    doc.y += 6;
    for (const [label, value] of present) {
      const y = doc.y;
      doc.font("semibold").fontSize(8).fillColor(GRAY).text(label, left, y, { width: 150 });
      doc.font("regular").fillColor("#111827").text(value, left + 155, y, { width: contentWidth - 155 });
      doc.y = Math.max(doc.y, y + 11) + 2;
    }
    doc.y += 6;
  };

  fields("Documento", [
    ["Fecha de emisión", formatDay(view.issueDate)],
    ["Hora de emisión", formatTime(view.issueTime)],
    view.dueDate || view.payment.dueDate ? ["Fecha de vencimiento", formatDay(view.dueDate ?? view.payment.dueDate ?? "")] : null,
    ["Forma de pago", `${PAYMENT_FORM_NAMES[view.payment.formCode] ?? "Código"} (${view.payment.formCode})`],
    ["Medio de pago", `${PAYMENT_MEANS_NAMES[view.payment.meansCode] ?? "Código"} (${view.payment.meansCode})`],
    ["Moneda", "Peso colombiano (COP)"],
  ]);

  const customer = view.customer;
  fields("Adquiriente", [
    ["Nombre", customer.name],
    ["Identificación", `${ID_TYPE_NAMES[customer.idType ?? ""] ?? "Documento"} ${customer.idNumber}`],
    ["Responsabilidad fiscal", `${customer.taxLevelCode} · ${customer.taxSchemeName}`],
    extras.lotLabel ? ["Lote", extras.lotLabel] : null,
    customer.email ? ["Correo", customer.email] : null,
  ]);

  if (view.billingReference) {
    fields("Factura referenciada", [
      ["Factura", view.billingReference.number],
      ["Fecha de la factura", formatDay(view.billingReference.issueDate)],
      ["CUFE", view.billingReference.cufe],
      view.correction ? ["Concepto de corrección", `${view.correction.code} · ${view.correction.description}`] : null,
      extras.reason ? ["Motivo", extras.reason] : null,
    ]);
  }

  // Líneas: base, IVA y total.
  const columns = [
    { label: "#", width: 22, align: "left" as const },
    { label: "Descripción", width: 214, align: "left" as const },
    { label: "Base", width: 80, align: "right" as const },
    { label: "IVA %", width: 46, align: "right" as const },
    { label: "IVA", width: 70, align: "right" as const },
    { label: "Total", width: contentWidth - 22 - 214 - 80 - 46 - 70, align: "right" as const },
  ];
  const tableHeader = () => {
    ensureSpace(40);
    const y = doc.y;
    doc.rect(left, y, contentWidth, 18).fill(brand.colors.accent);
    let x = left;
    doc.font("semibold").fontSize(8).fillColor("#FFFFFF");
    for (const col of columns) {
      doc.text(col.label, x + 4, y + 5, { width: col.width - 8, align: col.align });
      x += col.width;
    }
    doc.y = y + 22;
  };
  tableHeader();
  for (const line of view.lines) {
    const description = line.itemCode ? `${line.description}\nCódigo ${line.itemCode}` : line.description;
    doc.font("regular").fontSize(8);
    const height = Math.max(doc.heightOfString(description, { width: columns[1]!.width - 8 }), 10) + 8;
    if (doc.y + height > bottom) {
      doc.addPage();
      doc.y = PAGE.margin;
      tableHeader();
    }
    const y = doc.y;
    const values = [line.id, description, formatCOP(line.base), pct(line.vatRatePct), formatCOP(line.vat), formatCOP(line.total)];
    let x = left;
    doc.fillColor("#111827");
    values.forEach((value, index) => {
      const col = columns[index]!;
      doc.font(index === 5 ? "semibold" : "regular").text(value, x + 4, y + 2, { width: col.width - 8, align: col.align });
      x += col.width;
    });
    doc.moveTo(left, y + height).lineTo(left + contentWidth, y + height).lineWidth(0.5).strokeColor(LIGHT).stroke();
    doc.y = y + height + 2;
  }

  // Totales.
  ensureSpace(70);
  const totalsX = left + contentWidth - 220;
  const totalRow = (label: string, value: number, strong: boolean) => {
    const y = doc.y;
    doc.font(strong ? "extrabold" : "semibold").fontSize(strong ? 10.5 : 8.5).fillColor(strong ? brand.colors.accent : GRAY);
    doc.text(label, totalsX, y, { width: 120 });
    doc.text(formatCOP(value), totalsX + 120, y, { width: 100, align: "right" });
    doc.y = y + (strong ? 16 : 13);
  };
  doc.y += 6;
  totalRow("Subtotal (base)", view.totals.lineExtension, false);
  totalRow("IVA", view.totals.vat, false);
  totalRow(isInvoice ? "Total" : "Total acreditado", view.totals.payable, true);
  doc.font("regular").fontSize(7.5).fillColor(GRAY).text("Valores con IVA incluido.", totalsX, doc.y, { width: 220, align: "right" });
  doc.y += 10;

  if (view.notes.length > 0) {
    ensureSpace(30);
    doc.font("semibold").fontSize(8.5).fillColor(brand.colors.accent).text("Notas", left, doc.y, { width: contentWidth });
    doc.font("regular").fontSize(8).fillColor("#111827");
    for (const note of view.notes) doc.text(note, left, doc.y, { width: contentWidth });
  }

  // Pie en todas las páginas: QR, CUFE/CUDE, resolución y software.
  const range = doc.bufferedPageRange();
  const resolution = view.resolution;
  const resolutionText = resolution
    ? `Autorización de numeración de facturación DIAN No. ${resolution.number}${
        extras.resolutionDate ? ` del ${formatDay(extras.resolutionDate)}` : ""
      }, prefijo ${resolution.prefix || "(sin prefijo)"}, rango del ${resolution.prefix}${resolution.from} al ${resolution.prefix}${
        resolution.to
      }, vigente del ${formatDay(resolution.validFrom)} al ${formatDay(resolution.validTo)}.`
    : null;
  const softwareText = `Documento generado con software propio «${brand.softwareName}» del emisor ${supplier.name}, NIT ${formatNit(
    `${supplier.idNumber}-${supplier.dv ?? ""}`,
  )} (fabricante y proveedor tecnológico). Representación gráfica del documento electrónico validado por la DIAN.`;
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    // El pie va dentro del margen inferior: sin esto, pdfkit abriría una página nueva al escribirlo.
    doc.page.margins.bottom = 0;
    const top = PAGE.height - PAGE.margin - FOOTER_HEIGHT + 12;
    doc.moveTo(left, top - 6).lineTo(left + contentWidth, top - 6).lineWidth(0.8).strokeColor(brand.colors.primary).stroke();
    doc.image(qrPng, left, top, { width: QR_SIZE, height: QR_SIZE });
    const textX = left + QR_SIZE + 12;
    const textWidth = contentWidth - QR_SIZE - 12;
    doc.font("semibold").fontSize(7.5).fillColor(brand.colors.accent).text(keyLabel, textX, top, { width: textWidth, lineBreak: false });
    doc.font("regular").fontSize(7).fillColor("#111827").text(view.uuid, textX, top + 10, { width: textWidth });
    let y = doc.y + 4;
    if (resolutionText) {
      doc.font("regular").fontSize(7).fillColor(GRAY).text(resolutionText, textX, y, { width: textWidth });
      y = doc.y + 3;
    }
    doc.font("regular").fontSize(7).fillColor(GRAY).text(softwareText, textX, y, { width: textWidth });
    doc.text(`Consulta: ${view.qrUrl}`, textX, doc.y + 3, { width: textWidth, link: view.qrUrl });
    doc.text(`Página ${i - range.start + 1} de ${range.count}`, left, PAGE.height - PAGE.margin - 8, {
      width: contentWidth,
      align: "right",
      lineBreak: false,
    });
  }

  doc.end();
  return finished;
}
