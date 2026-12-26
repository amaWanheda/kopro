import "server-only";

import { CIRCULAR_FILE_NAME_MAX } from "@/config/circulars";

/**
 * PDF adjunto de las circulares: lectura acotada del cuerpo, comprobación por el
 * contenido, nombre limpio y encabezados de la descarga. Sin acceso a la base.
 */

/**
 * PDF por su contenido, no por la extensión ni el tipo que declara el
 * navegador: empieza con `%PDF-` y termina (en su último KB) con `%%EOF`.
 */
export function isPdf(file: Buffer): boolean {
  if (file.length < 5 || file.subarray(0, 5).toString("latin1") !== "%PDF-") return false;
  return file.subarray(Math.max(0, file.length - 1024)).includes("%%EOF", 0, "latin1");
}

/** Nombre por defecto si el que llega no sirve. */
export const DEFAULT_PDF_NAME = "circular.pdf";

/**
 * Nombre limpio para guardar y descargar: sin la ruta (lo que haya antes de la
 * última `/` o `\`), sin caracteres de control ni de formato invisibles, sin
 * los reservados de los sistemas de archivos, con espacios simples, terminado
 * en `.pdf` y de máximo `CIRCULAR_FILE_NAME_MAX` caracteres.
 */
export function cleanPdfFileName(raw: string | null | undefined): string {
  if (!raw) return DEFAULT_PDF_NAME;
  const base = raw.normalize("NFC").split(/[/\\]/).at(-1) ?? "";
  let name = base
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")
    .replace(/[<>:"|?*]/g, "")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/\.pdf$/i, "")
    .replace(/^\.+/, "")
    .trim();
  const room = CIRCULAR_FILE_NAME_MAX - ".pdf".length;
  if ([...name].length > room) name = [...name].slice(0, room).join("").trim();
  return name === "" ? DEFAULT_PDF_NAME : `${name}.pdf`;
}

export type LimitedBody = { ok: true; file: Buffer } | { ok: false; reason: "empty" | "too_large" };

/**
 * Lee el cuerpo de la petición y lo corta en cuanto pasa de `max` bytes, sin
 * fiarse de `Content-Length` (lo escribe el cliente): nunca guarda en memoria
 * más de `max` + un trozo.
 */
export async function readBodyLimited(body: ReadableStream<Uint8Array> | null, max: number): Promise<LimitedBody> {
  if (!body) return { ok: false, reason: "empty" };
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return { ok: false, reason: "too_large" };
    }
    chunks.push(value);
  }
  if (total === 0) return { ok: false, reason: "empty" };
  return { ok: true, file: Buffer.concat(chunks, total) };
}

/**
 * La petición sale de la propia app: el navegador manda `Origin` en todo POST
 * y no deja que una página lo falsee. Debe existir y coincidir con el host al
 * que llegó la petición (el mismo criterio de Next.js para las server actions);
 * si el navegador manda `Sec-Fetch-Site`, debe ser `same-origin`.
 */
export function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin || origin === "null") return false;
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite !== null && fetchSite !== "same-origin") return false;
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }
  const host = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() || request.headers.get("host") || new URL(request.url).host;
  return originHost.toLowerCase() === host.toLowerCase();
}

/** Encabezados de la descarga: siempre como archivo, tipo fijo, sin caché y sin adivinar el tipo. */
export function pdfDownloadHeaders(fileName: string): HeadersInit {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return {
    "Content-Type": "application/pdf",
    "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'",
  };
}
