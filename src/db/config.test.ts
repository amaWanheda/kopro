import { describe, expect, it } from "vitest";

import { dbTlsOptions, describeTarget, parseDatabaseUrl } from "./config";

const VERIFIED = { rejectUnauthorized: true, verifyIdentity: true, minVersion: "TLSv1.2" };

describe("DATABASE_URL", () => {
  it("separa host, puerto, usuario, contraseña y base", () => {
    expect(parseDatabaseUrl("mysql://app:cl%40ve@db.example.dev:41234/kopro")).toEqual({
      host: "db.example.dev",
      port: 41234,
      user: "app",
      password: "cl@ve",
      database: "kopro",
    });
    expect(parseDatabaseUrl("mysql://kopro:x@127.0.0.1/kopro").port).toBe(3306);
  });

  it("rechaza parámetros en la URL: mysql2 los antepondría a la configuración de TLS", () => {
    expect(() => parseDatabaseUrl("mysql://a:b@db.example.dev/kopro?ssl=false")).toThrow(/DB_TLS/);
    expect(() => parseDatabaseUrl("mysql://a:b@db.example.dev/kopro?ssl-mode=REQUIRED")).toThrow(/parámetros/);
  });

  it("exige una URL de MariaDB con base", () => {
    expect(() => parseDatabaseUrl(undefined)).toThrow(/DATABASE_URL/);
    expect(() => parseDatabaseUrl("postgres://a:b@h/db")).toThrow(/MariaDB/);
    expect(() => parseDatabaseUrl("mysql://a:b@db.example.dev")).toThrow(/base/);
  });

  it("al describir el destino no muestra usuario ni contraseña", () => {
    const target = parseDatabaseUrl("mysql://usuario_secreto:clave_secreta@db.example.dev:41234/kopro");
    const text = describeTarget(target, dbTlsOptions(target.host, ""));
    expect(text).toContain("db.example.dev:41234");
    expect(text).toContain("kopro");
    expect(text).not.toMatch(/usuario_secreto|clave_secreta/);
  });
});

describe("TLS hacia MariaDB", () => {
  it("es obligatorio y verificado fuera de local", () => {
    expect(dbTlsOptions("db.example.dev", undefined)).toEqual(VERIFIED);
    expect(dbTlsOptions("db.example.dev", "")).toEqual(VERIFIED);
    expect(dbTlsOptions("db.example.dev", "on")).toEqual(VERIFIED);
  });

  it("no se puede apagar fuera de local", () => {
    expect(() => dbTlsOptions("db.example.dev", "off")).toThrow(/obligatorio/);
    expect(() => dbTlsOptions("10.0.0.5", "off")).toThrow(/obligatorio/);
  });

  it("en local va apagado por defecto y se puede activar", () => {
    for (const host of ["127.0.0.1", "localhost", "::1"]) {
      expect(dbTlsOptions(host, "")).toBeUndefined();
      expect(dbTlsOptions(host, "off")).toBeUndefined();
    }
    expect(dbTlsOptions("localhost", "on")).toEqual(VERIFIED);
  });

  it("exige el nombre del host, no una IP, para verificar el certificado", () => {
    expect(() => dbTlsOptions("203.0.113.7", "")).toThrow(/nombre del host/);
  });

  it("rechaza valores desconocidos", () => {
    expect(() => dbTlsOptions("db.example.dev", "false")).toThrow(/DB_TLS/);
  });
});
