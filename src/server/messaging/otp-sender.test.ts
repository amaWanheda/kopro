import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DevOtpSender,
  getOtpSender,
  maskPhone,
  otpMessageText,
  OtpSenderNotConfiguredError,
} from "./otp-sender";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("getOtpSender", () => {
  it("usa el adaptador de desarrollo fuera de producción", () => {
    expect(getOtpSender({ NODE_ENV: "development" })).toBeInstanceOf(DevOtpSender);
    expect(getOtpSender({ NODE_ENV: "test", OTP_SENDER: "dev" })).toBeInstanceOf(DevOtpSender);
  });

  it("nunca usa el adaptador de desarrollo en producción", () => {
    expect(() => getOtpSender({ NODE_ENV: "production" })).toThrow(OtpSenderNotConfiguredError);
    expect(() => getOtpSender({ NODE_ENV: "production", OTP_SENDER: "dev" })).toThrow(
      OtpSenderNotConfiguredError,
    );
  });

  it("falla con un proveedor desconocido", () => {
    expect(() => getOtpSender({ NODE_ENV: "development", OTP_SENDER: "otro" })).toThrow(
      OtpSenderNotConfiguredError,
    );
  });
});

describe("DevOtpSender", () => {
  it("no escribe el teléfono completo", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    await new DevOtpSender().send({
      channel: "whatsapp",
      to: "+573001234567",
      code: "123456",
      expiresInMinutes: 10,
    });
    const line = String(log.mock.calls[0]?.[0]);
    expect(line).not.toContain("3001234567");
    expect(line).toContain("67");
  });
});

describe("textos", () => {
  it("arma el mensaje y enmascara el teléfono", () => {
    expect(otpMessageText("012345", 10)).toContain("012345");
    expect(maskPhone("+573001234567")).toBe("•••••••••••67");
  });
});
