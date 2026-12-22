import { describe, expect, it } from "vitest";

import { seedMode } from "./seed-guard";

const LOCAL = "mysql://kopro:kopro_dev@127.0.0.1:3306/kopro";
const REMOTE = "mysql://app:clave@db.example.dev:41234/kopro";

describe("seed: dónde puede correr", () => {
  it("en local siembra con superadmin de prueba", () => {
    expect(seedMode({ DATABASE_URL: LOCAL }, false)).toBe("local");
  });

  it("nunca en producción, ni siquiera con el permiso de preview", () => {
    for (const env of [{ NODE_ENV: "production" }, { VERCEL_ENV: "production" }]) {
      expect(() => seedMode({ ...env, DATABASE_URL: LOCAL }, false)).toThrow(/producción/);
      expect(() => seedMode({ ...env, DATABASE_URL: REMOTE, SEED_ALLOW_PREVIEW: "true" }, true)).toThrow(/producción/);
    }
  });

  it("db:seed no corre contra una base remota", () => {
    expect(() => seedMode({ DATABASE_URL: REMOTE, SEED_ALLOW_PREVIEW: "true" }, false)).toThrow(/local/);
  });

  it("db:seed:preview exige SEED_ALLOW_PREVIEW=true", () => {
    expect(() => seedMode({ DATABASE_URL: REMOTE }, true)).toThrow(/SEED_ALLOW_PREVIEW/);
    expect(() => seedMode({ DATABASE_URL: REMOTE, SEED_ALLOW_PREVIEW: "1" }, true)).toThrow(/SEED_ALLOW_PREVIEW/);
    expect(seedMode({ DATABASE_URL: REMOTE, SEED_ALLOW_PREVIEW: "true" }, true)).toBe("preview");
  });

  it("db:seed:preview no apunta a la base local", () => {
    expect(() => seedMode({ DATABASE_URL: LOCAL, SEED_ALLOW_PREVIEW: "true" }, true)).toThrow(/local/);
  });
});
