import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { readSingleFileZip } from "@/test/dian-mock";

import { dianOutcome } from "../submission";

import type { DianResult } from "./client";
import { dianFileNames } from "./file-names";
import { isAlreadyProcessed, rejectionSummary, sanitizeDianText } from "./messages";
import { zipSingleFile } from "./zip";

describe("dianFileNames (anexo 6.5.7-6.5.8)", () => {
  it("NIT sin DV a 10 dígitos, 000, año de 2 dígitos y consecutivo hexadecimal de 8", () => {
    expect(dianFileNames("902122046", 2026, 1)).toEqual({
      xml: "fv09021220460002600000001.xml",
      zip: "z09021220460002600000001.zip",
    });
    expect(dianFileNames("902122046", 2027, 255).xml).toBe("fv090212204600027000000FF.xml");
    expect(dianFileNames("902122046", 2026, 0xffffffff).zip).toBe("z090212204600026FFFFFFFF.zip");
  });

  it("rechaza NIT o consecutivo fuera de rango", () => {
    expect(() => dianFileNames("90212204-6", 2026, 1)).toThrow();
    expect(() => dianFileNames("902122046", 2026, 0)).toThrow();
    expect(() => dianFileNames("902122046", 2026, 0x100000000)).toThrow();
    expect(() => dianFileNames("902122046", 2026, 1.5)).toThrow();
  });
});

describe("zipSingleFile", () => {
  const content = Buffer.from(`<?xml version="1.0"?><Invoice>${"á".repeat(2000)}</Invoice>`, "utf8");

  it("se lee con un lector de ZIP independiente", () => {
    const zip = zipSingleFile("fv09021220460002600000001.xml", content, new Date("2026-12-25T15:30:00Z"));
    expect(readSingleFileZip(zip)).toEqual({ name: "fv09021220460002600000001.xml", content: content.toString("utf8") });
  });

  it("unzip valida el CRC y extrae el mismo contenido", () => {
    const dir = mkdtempSync(join(tmpdir(), "kopro-zip-"));
    try {
      const path = join(dir, "z.zip");
      writeFileSync(path, zipSingleFile("fv.xml", content, new Date("2026-12-25T15:30:00Z")));
      expect(execFileSync("unzip", ["-tq", path]).toString()).toMatch(/No errors/);
      expect(execFileSync("unzip", ["-p", path, "fv.xml"])).toEqual(content);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rechaza nombres no ASCII", () => {
    expect(() => zipSingleFile("factura ñ.xml", content, new Date())).toThrow();
    expect(() => zipSingleFile("", content, new Date())).toThrow();
  });
});

describe("mensajes de la DIAN", () => {
  it("ocultan series de 6 o más dígitos (documentos) y conservan los códigos de regla", () => {
    expect(sanitizeDianText("Regla: FAK24,  Rechazo: el documento 1020304050\n no es válido")).toBe(
      "Regla: FAK24, Rechazo: el documento [número] no es válido",
    );
    expect(sanitizeDianText("x".repeat(2000))).toHaveLength(1000);
  });

  it("reconocen la regla 90 (documento procesado anteriormente)", () => {
    expect(isAlreadyProcessed(["Regla: 90, Rechazo: Documento con CUFE [número] procesado anteriormente."])).toBe(true);
    expect(isAlreadyProcessed(["Documento procesado anteriormente"])).toBe(true);
    expect(isAlreadyProcessed(["Regla: 900, Notificación: otra cosa", "Regla: FAD09e, Rechazo: fecha"])).toBe(false);
  });

  it("resumen: primero los rechazos, con tope", () => {
    const messages = [
      "Regla: FAJ44b, Notificación: aviso",
      ...Array.from({ length: 7 }, (_, i) => `Regla: FAX${i}, Rechazo: error ${i}`),
    ];
    expect(rejectionSummary(messages)).toBe(
      "Regla: FAX0, Rechazo: error 0 · Regla: FAX1, Rechazo: error 1 · Regla: FAX2, Rechazo: error 2 · " +
        "Regla: FAX3, Rechazo: error 3 · Regla: FAX4, Rechazo: error 4 · y 2 más",
    );
    expect(rejectionSummary([])).toBe("sin detalle de reglas");
  });
});

describe("dianOutcome", () => {
  const result = (isValid: boolean | null, statusCode: string | null): DianResult => ({
    isValid,
    statusCode,
    statusDescription: null,
    statusMessage: null,
    errors: [],
    applicationResponse: null,
    documentKey: null,
    fileName: null,
  });

  it("00 o 0 válido → aceptada; 99 no válido → rechazada; lo demás, pendiente", () => {
    expect(dianOutcome(result(true, "00"))).toBe("accepted");
    expect(dianOutcome(result(true, "0"))).toBe("accepted");
    expect(dianOutcome(result(false, "99"))).toBe("rejected");
    expect(dianOutcome(result(false, "66"))).toBe("pending");
    expect(dianOutcome(result(false, "90"))).toBe("pending");
    expect(dianOutcome(result(null, null))).toBe("pending");
    expect(dianOutcome(result(true, "99"))).toBe("pending");
  });
});
