import "server-only";

import { readFileSync } from "node:fs";
import path from "node:path";

import PDFDocument from "pdfkit";

import type { Brand } from "@/config/brand";

import type { CertificateDocument } from "./peace-certificates";

/**
 * PDF del paz y salvo, con pdfkit: tamaño carta, con el logo, los colores y las
 * fuentes de la configuración de marca. Sin cédula, teléfono ni correo.
 */

const PAGE = { width: 612, height: 792, margin: 56 } as const; // Carta.
const GRAY = "#4B5563";
const INK = "#111827";

/** `2026-12-26` → `26 de diciembre de 2026`. */
const longDate = new Intl.DateTimeFormat("es-CO", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
export function formatLongDay(day: string): string {
  return longDate.format(new Date(`${day}T00:00:00Z`));
}

/** El texto del certificado, tal cual lo pide el cliente. */
export function certificateText(certificate: CertificateDocument, brand: Brand): string {
  return (
    `${brand.legalName} hace constar que, a ${formatLongDay(certificate.issuedOn)}, el lote ${certificate.lotNumber} ` +
    `de la manzana ${certificate.blockNumber} del proyecto ${certificate.projectName}, a nombre de ${certificate.residentName}, ` +
    "se encuentra a paz y salvo por concepto de cuotas de administración ordinarias y extraordinarias, multas e intereses de mora. " +
    `Este certificado es válido hasta el ${formatLongDay(certificate.validUntil)}.`
  );
}

export function certificateFileName(certificate: CertificateDocument): string {
  const safe = (part: string) => part.replace(/[^0-9A-Za-z]/g, "");
  return `paz-y-salvo-${certificate.number}-mz${safe(certificate.blockNumber)}-lote${safe(certificate.lotNumber)}.pdf`;
}

export async function renderCertificatePdf(certificate: CertificateDocument, brand: Brand): Promise<Buffer> {
  const logo = readFileSync(path.join(process.cwd(), "public", brand.logos.compact.src));
  const doc = new PDFDocument({
    size: "LETTER",
    margin: PAGE.margin,
    lang: "es-CO",
    displayTitle: true,
    info: {
      Title: `Paz y salvo No. ${certificate.number}`,
      Author: brand.legalName,
      Creator: brand.softwareName,
      Producer: brand.softwareName,
    },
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
  const width = PAGE.width - 2 * PAGE.margin;

  // Encabezado: logo, marca, razón social y NIT.
  doc.image(logo, left, PAGE.margin, { fit: [64, 64] });
  doc.font("extrabold").fontSize(14).fillColor(brand.colors.accent).text(brand.name, left + 78, PAGE.margin + 4, { width: width - 78 });
  doc.font("regular").fontSize(9).fillColor(GRAY).text(brand.slogan, { width: width - 78 });
  doc.text(`${brand.legalName} · NIT ${brand.nit}`, { width: width - 78 });
  doc.y = PAGE.margin + 84;
  doc.moveTo(left, doc.y).lineTo(left + width, doc.y).lineWidth(1.5).strokeColor(brand.colors.primary).stroke();

  // Título y número.
  doc.y += 28;
  doc.font("extrabold").fontSize(22).fillColor(brand.colors.accent).text("PAZ Y SALVO", left, doc.y, { width, align: "center" });
  doc.font("semibold").fontSize(11).fillColor(brand.colors.primary).text(`No. ${certificate.number}`, { width, align: "center" });
  doc.y += 22;

  // Datos.
  const field = (label: string, value: string) => {
    const y = doc.y;
    doc.font("semibold").fontSize(10).fillColor(GRAY).text(label, left, y, { width: 140 });
    doc.font("regular").fillColor(INK).text(value, left + 150, y, { width: width - 150 });
    doc.y = Math.max(doc.y, y + 14) + 4;
  };
  field("Proyecto", certificate.projectName);
  field("Residente", certificate.residentName);
  field("Manzana y lote", `Manzana ${certificate.blockNumber} · Lote ${certificate.lotNumber}`);
  field("Fecha de emisión", formatLongDay(certificate.issuedOn));
  field("Válido hasta", formatLongDay(certificate.validUntil));
  doc.y += 18;

  // Texto del certificado.
  doc.font("regular").fontSize(11.5).fillColor(INK).text(certificateText(certificate, brand), left, doc.y, {
    width,
    align: "justify",
    lineGap: 4,
  });
  doc.y += 56;

  // Firma.
  const signatureWidth = 200;
  const signatureX = left + (width - signatureWidth) / 2;
  const signatureY = doc.y;
  doc.image(certificate.signer.png, signatureX, signatureY, { fit: [signatureWidth, 80], align: "center", valign: "bottom" });
  const lineY = signatureY + 86;
  doc.moveTo(signatureX - 20, lineY).lineTo(signatureX + signatureWidth + 20, lineY).lineWidth(0.8).strokeColor(INK).stroke();
  doc.font("semibold").fontSize(11).fillColor(INK).text(certificate.signer.name, left, lineY + 6, { width, align: "center" });
  doc.font("regular").fontSize(10).fillColor(GRAY).text(certificate.signer.title, { width, align: "center" });
  doc.text(brand.legalName, { width, align: "center" });

  // Pie.
  doc.page.margins.bottom = 0;
  const footerY = PAGE.height - PAGE.margin;
  doc.moveTo(left, footerY - 8).lineTo(left + width, footerY - 8).lineWidth(0.8).strokeColor(brand.colors.primary).stroke();
  doc
    .font("regular")
    .fontSize(8)
    .fillColor(GRAY)
    .text(`${brand.legalName} · NIT ${brand.nit} · Paz y salvo No. ${certificate.number}`, left, footerY, {
      width,
      align: "center",
      lineBreak: false,
    });

  doc.end();
  return finished;
}
