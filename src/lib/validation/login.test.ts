import { describe, expect, it } from "vitest";

import { residentLoginSchema, staffLoginSchema } from "./login";

const PROJECT = "10000000-0000-4000-8000-000000000001";
const base = { projectId: PROJECT, blockNumber: "4", lotNumber: "12", cedula: "1020304050" };

describe("residentLoginSchema", () => {
  it("acepta proyecto, manzana, lote y cédula", () => {
    expect(residentLoginSchema.parse({ ...base, cedula: " 1020304050 " })).toEqual(base);
  });

  it("normaliza manzana y lote igual que la base", () => {
    expect(residentLoginSchema.parse({ ...base, blockNumber: " b ", lotNumber: "012a" })).toEqual({
      ...base,
      blockNumber: "B",
      lotNumber: "12A",
    });
  });

  it("exige un proyecto con formato de id", () => {
    for (const projectId of [undefined, null, "", "1", "' or 1=1 --", [PROJECT], { id: PROJECT }]) {
      const parsed = residentLoginSchema.safeParse({ ...base, projectId });
      expect(parsed.error?.issues[0]?.message).toBe("Elige tu proyecto de la lista.");
    }
  });

  it("rechaza manzana o lote vacíos, en cero, largos o con símbolos", () => {
    for (const value of [undefined, "", "0", "4-A", "123456"]) {
      expect(residentLoginSchema.safeParse({ ...base, blockNumber: value }).success).toBe(false);
      expect(residentLoginSchema.safeParse({ ...base, lotNumber: value }).success).toBe(false);
    }
  });

  it("rechaza cédulas con puntos, cortas o largas", () => {
    for (const cedula of ["1.020.304", "12345", "12345678901"]) {
      expect(residentLoginSchema.safeParse({ ...base, cedula }).success).toBe(false);
    }
  });
});

describe("staffLoginSchema", () => {
  it("normaliza el correo y no toca la contraseña", () => {
    expect(staffLoginSchema.parse({ email: " Ana@Demo.CO ", password: " Clave 1 " })).toEqual({
      email: "ana@demo.co",
      password: " Clave 1 ",
    });
  });

  it("rechaza correo inválido o contraseña vacía", () => {
    expect(staffLoginSchema.safeParse({ email: "ana", password: "x" }).success).toBe(false);
    expect(staffLoginSchema.safeParse({ email: "ana@demo.co", password: "" }).success).toBe(false);
  });
});
