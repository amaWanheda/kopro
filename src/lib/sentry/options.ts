import type { init } from "@sentry/nextjs";

import { scrubBreadcrumb, scrubEvent } from "./scrub";

/**
 * Opciones comunes de Sentry (navegador, servidor y edge). El DSN viene solo de
 * `NEXT_PUBLIC_SENTRY_DSN`; sin él, `initSentry` no inicializa nada.
 *
 * Habeas Data (Ley 1581): en Sentry 11 `sendDefaultPii` ya no existe; lo
 * reemplaza `dataCollection`, que aquí apaga todo (usuario, cookies, cabeceras,
 * cuerpos y query strings). Además, todo evento, transacción y migaja pasa por
 * `scrubEvent`/`scrubBreadcrumb` antes de salir.
 */
export type SentryOptions = Parameters<typeof init>[0];

export function sentryOptions(dsn: string): SentryOptions {
  return {
    dsn,
    environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV,
    tracesSampleRate: 0.1,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
    },
    beforeSend: (event) => scrubEvent(event),
    beforeSendTransaction: (event) => scrubEvent(event),
    beforeBreadcrumb: (breadcrumb) => scrubBreadcrumb(breadcrumb),
  };
}

/** Llama a `init` solo si hay DSN: sin él, Sentry no se carga ni hace nada. */
export function initSentry(dsn: string | undefined, init: (options: SentryOptions) => unknown): boolean {
  if (!dsn?.trim()) return false;
  init(sentryOptions(dsn.trim()));
  return true;
}
