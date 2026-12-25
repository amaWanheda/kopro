import { afterEach, describe, expect, it, vi } from "vitest";

import {
  decryptPii,
  encryptPii,
  loadPiiKeyring,
  openResidentDocument,
  PiiConfigError,
  PiiDecryptError,
  sealResidentDocument,
  trySealResidentDocument,
} from "./pii";

/** Llaves de PRUEBA (nunca la real). */
const KEY = Buffer.alloc(32, 1);
const OTHER_KEY = Buffer.alloc(32, 2);
const keyring = new Map([[1, KEY]]);
const CEDULA = "1020304050";
const resident = { projectId: "10000000-0000-4000-8000-000000000001", residentId: "30000000-0000-4000-8000-000000000001" };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("encryptPii / decryptPii (AES-256-GCM)", () => {
  it("cifra y descifra, con la versión de la llave junto al dato y sin el valor en claro", () => {
    const sealed = encryptPii(CEDULA, "ctx", keyring);
    expect(sealed).toMatch(/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$/);
    expect(sealed).not.toContain(CEDULA);
    expect(decryptPii(sealed, "ctx", keyring)).toBe(CEDULA);
  });

  it("usa un IV aleatorio distinto en cada cifrado", () => {
    const sealed = Array.from({ length: 50 }, () => encryptPii(CEDULA, "ctx", keyring));
    const ivs = sealed.map((s) => s.split(".")[1]);
    expect(new Set(ivs).size).toBe(50);
    expect(new Set(sealed).size).toBe(50);
  });

  it("con otra llave, otro contexto o el dato alterado falla sin revelar nada", () => {
    const sealed = encryptPii(CEDULA, "ctx", keyring);
    const attempts = [
      () => decryptPii(sealed, "ctx", new Map([[1, OTHER_KEY]])),
      () => decryptPii(sealed, "otro", keyring),
      // Primer carácter del cifrado: cambia bits del dato (el último puede ser solo relleno).
      () => {
        const parts = sealed.split(".");
        const data = parts[3] ?? "";
        parts[3] = (data[0] === "A" ? "B" : "A") + data.slice(1);
        return decryptPii(parts.join("."), "ctx", keyring);
      },
      () => decryptPii(sealed.replace(/^v1/, "v2"), "ctx", keyring),
      () => decryptPii("no-es-un-cifrado", "ctx", keyring),
    ];
    for (const attempt of attempts) {
      const error = (() => {
        try {
          attempt();
        } catch (e) {
          return e;
        }
      })();
      expect(error).toBeInstanceOf(PiiDecryptError);
      expect(String((error as Error).message)).not.toContain(CEDULA);
      expect((error as Error).message).toBe("No se pudo descifrar el dato personal.");
    }
  });

  it("la cédula de un residente solo se abre para ese residente", () => {
    const sealed = sealResidentDocument(resident, CEDULA, keyring);
    expect(openResidentDocument(resident, sealed, keyring)).toBe(CEDULA);
    expect(() =>
      openResidentDocument({ ...resident, residentId: "30000000-0000-4000-8000-000000000002" }, sealed, keyring),
    ).toThrow(PiiDecryptError);
  });
});

describe("PII_ENCRYPTION_KEY", () => {
  it("se valida con Zod: 32 bytes en base64; el error nombra la variable, nunca el valor", () => {
    expect(loadPiiKeyring({ PII_ENCRYPTION_KEY: KEY.toString("base64") }).get(1)).toEqual(KEY);
    const bad = Buffer.alloc(16, 3).toString("base64");
    for (const value of [undefined, "", "no base64!", bad]) {
      const error = (() => {
        try {
          loadPiiKeyring({ PII_ENCRYPTION_KEY: value });
        } catch (e) {
          return e;
        }
      })();
      expect(error).toBeInstanceOf(PiiConfigError);
      expect((error as Error).message).toBe("Configuración incompleta o inválida: PII_ENCRYPTION_KEY.");
    }
  });

  it("sin llave, guardar la cédula no falla: queda vacía y el log no lleva la cédula", () => {
    vi.stubEnv("PII_ENCRYPTION_KEY", "");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(trySealResidentDocument(resident, CEDULA)).toBeNull();
    expect(log).toHaveBeenCalledOnce();
    expect(JSON.stringify(log.mock.calls)).not.toContain(CEDULA);
  });
});
