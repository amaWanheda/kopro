import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getMailer, MailNotConfiguredError } from "./mail";

const MAIL = { to: "ana@demo.co", subject: "Restablece tu contraseña", text: "Enlace: https://app.test/x?token=abc" };

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "kopro-mail-"));
  vi.stubEnv("MAIL_OUTBOX_DIR", dir);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe("getMailer", () => {
  it("en desarrollo guarda cada correo como archivo y no escribe su contenido en los logs", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("MAIL_TRANSPORT", "");
    const logs: string[] = [];
    vi.spyOn(console, "info").mockImplementation((...args) => logs.push(args.join(" ")));
    await getMailer().send(MAIL);
    await getMailer().send(MAIL);
    const files = await readdir(dir);
    expect(files).toHaveLength(2);
    const body = await readFile(path.join(dir, files[0] ?? ""), "utf8");
    expect(body).toContain("To: ana@demo.co");
    expect(body).toContain(MAIL.text);
    expect(logs.join("\n")).not.toMatch(/ana@demo|token|Restablece/);
  });

  it("en producción sin proveedor falla con un error claro y no guarda nada", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("MAIL_TRANSPORT", "");
    await expect(getMailer().send(MAIL)).rejects.toThrow(MailNotConfiguredError);
    await expect(getMailer().send(MAIL)).rejects.toThrow(/No hay proveedor de correo configurado/);
    expect(await readdir(dir)).toEqual([]);
  });

  it("MAIL_TRANSPORT=file lo fuerza (pruebas e2e con la app compilada)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("MAIL_TRANSPORT", "file");
    vi.spyOn(console, "info").mockImplementation(() => {});
    await getMailer().send(MAIL);
    expect(await readdir(dir)).toHaveLength(1);
  });

  it("rechaza un transporte desconocido", () => {
    vi.stubEnv("MAIL_TRANSPORT", "smtp");
    expect(() => getMailer()).toThrow(/MAIL_TRANSPORT/);
  });
});
