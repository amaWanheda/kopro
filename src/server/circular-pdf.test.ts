import { describe, expect, it } from "vitest";

import { CIRCULAR_PDF_MAX_BYTES } from "@/config/circulars";

import { SAMPLE_PDF } from "@/test/pdf";

import { cleanPdfFileName, DEFAULT_PDF_NAME, isPdf, isSameOriginRequest, pdfDownloadHeaders, readBodyLimited } from "./circular-pdf";

/** Un flujo que entrega `chunks` trozos de `size` bytes y cuenta cuántos se leyeron. */
function countingStream(chunks: number, size: number) {
  const state = { pulled: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.pulled >= chunks) return controller.close();
      state.pulled++;
      controller.enqueue(new Uint8Array(size).fill(0x25));
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { stream, state };
}

describe("isPdf", () => {
  it("por el contenido: %PDF- al inicio y %%EOF al final", () => {
    expect(isPdf(SAMPLE_PDF)).toBe(true);
    expect(isPdf(Buffer.concat([SAMPLE_PDF, Buffer.from("\n\n")]))).toBe(true);
  });

  it.each([
    ["texto", Buffer.from("hola, no soy un PDF")],
    ["vacío", Buffer.alloc(0)],
    ["JPEG", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])],
    ["HTML con nombre .pdf", Buffer.from("<html><script>alert(1)</script></html>")],
    ["cabecera sin final", Buffer.from("%PDF-1.7\nsin fin")],
    ["%PDF- más adelante", Buffer.concat([Buffer.from("xx"), SAMPLE_PDF])],
  ])("rechaza %s", (_, file) => {
    expect(isPdf(file)).toBe(false);
  });
});

describe("cleanPdfFileName", () => {
  it.each([
    ["Circular 7.pdf", "Circular 7.pdf"],
    ["acta.PDF", "acta.pdf"],
    ["sin extensión", "sin extensión.pdf"],
    ["../../etc/passwd", "passwd.pdf"],
    ["C:\\Users\\ana\\Documentos\\aviso.pdf", "aviso.pdf"],
    ["dos\u0000nul\u0007es.pdf", "dosnules.pdf"],
    ["con\r\nsalto.pdf", "consalto.pdf"],
    ["invisible\u202Efdp.exe", "invisiblefdp.exe.pdf"],
    ['comillas "y" <menores>.pdf', "comillas y menores.pdf"],
    ["   espacios    de   más   .pdf", "espacios de más.pdf"],
    ["...oculto.pdf", "oculto.pdf"],
    ["", DEFAULT_PDF_NAME],
    ["/", DEFAULT_PDF_NAME],
    [".pdf", DEFAULT_PDF_NAME],
  ])("%j → %j", (raw, clean) => {
    expect(cleanPdfFileName(raw)).toBe(clean);
  });

  it("sin nombre, el de siempre; uno largo se recorta a 120 con .pdf", () => {
    expect(cleanPdfFileName(null)).toBe(DEFAULT_PDF_NAME);
    const long = cleanPdfFileName(`${"á".repeat(300)}.pdf`);
    expect([...long].length).toBe(120);
    expect(long.endsWith(".pdf")).toBe(true);
  });
});

describe("readBodyLimited", () => {
  it("lee un cuerpo dentro del límite", async () => {
    const result = await readBodyLimited(new Response(SAMPLE_PDF).body, CIRCULAR_PDF_MAX_BYTES);
    expect(result).toEqual({ ok: true, file: SAMPLE_PDF });
  });

  it("vacío o sin cuerpo", async () => {
    expect(await readBodyLimited(null, 10)).toEqual({ ok: false, reason: "empty" });
    expect(await readBodyLimited(new Response(new Uint8Array(0)).body, 10)).toEqual({ ok: false, reason: "empty" });
  });

  it("justo en el límite pasa; un byte más no", async () => {
    expect((await readBodyLimited(new Response(new Uint8Array(100)).body, 100)).ok).toBe(true);
    expect(await readBodyLimited(new Response(new Uint8Array(101)).body, 100)).toEqual({ ok: false, reason: "too_large" });
  });

  it("corta la lectura al pasar del límite: no lee el resto ni lo guarda", async () => {
    // 64 MB ofrecidos en trozos de 64 KB; el límite es de 4 MB.
    const { stream, state } = countingStream(1024, 64 * 1024);
    expect(await readBodyLimited(stream, CIRCULAR_PDF_MAX_BYTES)).toEqual({ ok: false, reason: "too_large" });
    expect(state.cancelled).toBe(true);
    expect(state.pulled).toBeLessThanOrEqual(CIRCULAR_PDF_MAX_BYTES / (64 * 1024) + 2);
  });
});

describe("isSameOriginRequest", () => {
  const request = (headers: Record<string, string>) => new Request("http://localhost:3000/admin/circulares/x/adjunto", { method: "POST", headers });

  it("la propia app", () => {
    expect(isSameOriginRequest(request({ origin: "http://localhost:3000", host: "localhost:3000", "sec-fetch-site": "same-origin" }))).toBe(true);
    expect(isSameOriginRequest(request({ origin: "https://kopro.example", "x-forwarded-host": "kopro.example", host: "interno:3000" }))).toBe(true);
  });

  it.each([
    ["sin Origin", { host: "localhost:3000" }],
    ["Origin null", { origin: "null", host: "localhost:3000" }],
    ["otro origen", { origin: "https://malicioso.example", host: "localhost:3000" }],
    ["otro puerto", { origin: "http://localhost:4000", host: "localhost:3000" }],
    ["subdominio", { origin: "https://evil.kopro.example", "x-forwarded-host": "kopro.example" }],
    ["Sec-Fetch-Site cross-site", { origin: "http://localhost:3000", host: "localhost:3000", "sec-fetch-site": "cross-site" }],
    ["Sec-Fetch-Site same-site", { origin: "http://localhost:3000", host: "localhost:3000", "sec-fetch-site": "same-site" }],
    ["Origin inválido", { origin: "no es una url", host: "localhost:3000" }],
  ])("rechaza %s", (_, headers) => {
    expect(isSameOriginRequest(request(headers))).toBe(false);
  });
});

describe("pdfDownloadHeaders", () => {
  it("siempre como archivo, tipo fijo, sin caché ni adivinar el tipo; nombre UTF-8 codificado", () => {
    const headers = new Headers(pdfDownloadHeaders("Información \"vía\" ñ.pdf"));
    expect(headers.get("content-type")).toBe("application/pdf");
    expect(headers.get("content-disposition")).toBe(
      `attachment; filename="Informaci_n _v_a_ _.pdf"; filename*=UTF-8''${encodeURIComponent("Información \"vía\" ñ.pdf")}`,
    );
    expect(headers.get("cache-control")).toBe("private, no-store");
    expect(headers.get("x-content-type-options")).toBe("nosniff");
  });
});
