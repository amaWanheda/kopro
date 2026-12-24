import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";

/** Largo mínimo de `CRON_SECRET`: uno corto se rechaza (la ruta queda cerrada). */
const MIN_SECRET_LENGTH = 32;

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();

/**
 * ¿La petición trae `Authorization: Bearer <CRON_SECRET>`? Es lo que envía el
 * cron de Vercel; en Hostinger, el programador de tareas manda la misma
 * cabecera. Comparación en tiempo constante (sobre los hash, que miden lo
 * mismo, para no revelar el largo). Sin secreto configurado, nunca autoriza.
 */
export function isAuthorizedCron(authorization: string | null, secret: string | undefined = process.env.CRON_SECRET): boolean {
  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    console.error("[cron] CRON_SECRET no está configurado o es muy corto: se rechaza la petición.");
    return false;
  }
  if (!authorization) return false;
  return timingSafeEqual(digest(authorization), digest(`Bearer ${secret}`));
}
