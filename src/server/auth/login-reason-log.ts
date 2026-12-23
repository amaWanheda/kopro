import "server-only";

import { ConfigError } from "./env";
import type { StaffLoginFailure } from "./staff-login";

/** Motivo interno de un ingreso fallido de la administración, para la terminal. */
export type StaffLoginReason = StaffLoginFailure | "config" | "error";

const LABELS: Record<StaffLoginReason, string> = {
  credentials: "credenciales (el correo no existe o la contraseña no coincide)",
  locked: "bloqueo por intentos fallidos (por IP o por correo)",
  inactive: "cuenta inactiva (desactivada, invitada o con el proyecto inactivo)",
  unknown: "Better Auth rechazó el ingreso por otro motivo",
  config: "configuración (variables de entorno incompletas o inválidas)",
  error: "error interno (revisa el registro de [ingreso] falló staffLogin)",
};

/** Clasifica un error lanzado durante el ingreso. */
export function reasonForError(error: unknown): StaffLoginReason {
  return error instanceof ConfigError ? "config" : "error";
}

/**
 * Solo en desarrollo: escribe en la terminal por qué falló el ingreso de la
 * administración. Nunca lleva datos personales (ni correo, ni IP, ni
 * contraseña). En pruebas y producción no escribe nada: la pantalla y los
 * registros mantienen el mensaje genérico.
 */
export function logStaffLoginReason(reason: StaffLoginReason): void {
  if (process.env.NODE_ENV !== "development") return;
  console.warn(`[ingreso] administración rechazada (solo desarrollo): ${LABELS[reason]}`);
}
