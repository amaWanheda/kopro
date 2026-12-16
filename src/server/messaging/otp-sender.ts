import "server-only";

export type OtpChannel = "whatsapp" | "sms";

export type OtpMessage = {
  channel: OtpChannel;
  /** Celular en E.164 (`+573001234567`). */
  to: string;
  code: string;
  expiresInMinutes: number;
};

/**
 * Envío del código de ingreso. El proveedor de WhatsApp/SMS está por definir:
 * cada proveedor será un adaptador que implemente esta interfaz.
 * Un adaptador nunca debe escribir el teléfono ni el código en los logs.
 */
export interface OtpSender {
  send(message: OtpMessage): Promise<void>;
}

/** Texto del mensaje, igual para todos los proveedores. */
export function otpMessageText(code: string, expiresInMinutes: number): string {
  return `Tu código para ingresar es ${code}. Vence en ${expiresInMinutes} minutos. No lo compartas con nadie.`;
}

/** `+573001234567` → `•••••••••67` */
export function maskPhone(phone: string): string {
  return `${"•".repeat(Math.max(phone.length - 2, 0))}${phone.slice(-2)}`;
}

/**
 * Adaptador de desarrollo: no envía nada, muestra el código en la terminal de
 * `pnpm dev` para poder probar el flujo. Nunca se usa en producción (ver
 * `getOtpSender`), así que el código no llega a los logs de Vercel ni de Sentry.
 */
export class DevOtpSender implements OtpSender {
  async send(message: OtpMessage): Promise<void> {
    console.info(
      `[otp-dev] ${message.channel} a ${maskPhone(message.to)}: ${otpMessageText(message.code, message.expiresInMinutes)}`,
    );
  }
}

export class OtpSenderNotConfiguredError extends Error {
  constructor() {
    super("No hay proveedor de WhatsApp/SMS configurado para enviar códigos.");
    this.name = "OtpSenderNotConfiguredError";
  }
}

/**
 * Elige el adaptador según `OTP_SENDER`. Por ahora solo existe `dev`.
 * Cuando se elija el proveedor, agrega su adaptador aquí.
 */
export function getOtpSender(env: {
  NODE_ENV?: string;
  OTP_SENDER?: string;
} = process.env): OtpSender {
  const sender = env.OTP_SENDER ?? "dev";
  if (sender === "dev") {
    if (env.NODE_ENV === "production") throw new OtpSenderNotConfiguredError();
    return new DevOtpSender();
  }
  throw new OtpSenderNotConfiguredError();
}
