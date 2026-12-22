import { z } from "zod";

import { staffEmailSchema } from "./login";

/** Único mensaje tras pedir el enlace: no revela si el correo está registrado. */
export const RESET_REQUESTED_MESSAGE =
  "Si el correo está registrado, te enviamos un enlace para restablecer tu contraseña.";

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 72;

export const PASSWORD_RULE_HINT = `Mínimo ${PASSWORD_MIN_LENGTH} caracteres, con al menos una letra y un número, y distinta de tu correo.`;

/** «¿Olvidaste tu contraseña?»: solo el correo. */
export const passwordResetRequestSchema = z.object({ email: staffEmailSchema });

/**
 * La regla de contraseña de la administración, la misma en todos los flujos
 * (restablecer, invitación y cambio desde «Mi cuenta»).
 */
export const passwordSchema = z
  .string("Escribe la nueva contraseña.")
  .min(PASSWORD_MIN_LENGTH, `La contraseña debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres.`)
  .max(PASSWORD_MAX_LENGTH, `La contraseña debe tener máximo ${PASSWORD_MAX_LENGTH} caracteres.`)
  .regex(/\p{L}/u, "La contraseña debe tener al menos una letra.")
  .regex(/\d/, "La contraseña debe tener al menos un número.");

/** Ni el correo completo ni la parte antes de la @, sin distinguir mayúsculas. */
export function passwordDiffersFromEmail(password: string, email: string): boolean {
  const p = password.trim().toLowerCase();
  const e = email.trim().toLowerCase();
  return p !== e && p !== e.split("@")[0];
}

const EMAIL_MESSAGE = "La contraseña no puede ser tu correo.";
const MISMATCH_MESSAGE = "Las contraseñas no coinciden.";

/**
 * Nueva contraseña con confirmación (restablecer e invitación). Sin `email`
 * solo se revisa el formato; el servidor siempre la valida con el correo.
 */
export function newPasswordSchema(email?: string) {
  return z
    .object({ password: passwordSchema, confirm: z.string("Repite la contraseña.") })
    .refine((v) => v.password === v.confirm, { message: MISMATCH_MESSAGE, path: ["confirm"] })
    .refine((v) => !email || passwordDiffersFromEmail(v.password, email), {
      message: EMAIL_MESSAGE,
      path: ["password"],
    });
}

/** Cambio desde «Mi cuenta»: además pide la contraseña actual. */
export function changePasswordSchema(email?: string) {
  return z
    .object({
      current: z.string("Escribe tu contraseña actual.").min(1, "Escribe tu contraseña actual.").max(200),
      password: passwordSchema,
      confirm: z.string("Repite la contraseña."),
    })
    .refine((v) => v.password === v.confirm, { message: MISMATCH_MESSAGE, path: ["confirm"] })
    .refine((v) => !email || passwordDiffersFromEmail(v.password, email), {
      message: EMAIL_MESSAGE,
      path: ["password"],
    })
    .refine((v) => v.password !== v.current, {
      message: "La nueva contraseña debe ser distinta de la actual.",
      path: ["password"],
    });
}
