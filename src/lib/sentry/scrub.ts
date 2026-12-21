import type { Breadcrumb, Event } from "@sentry/nextjs";

/**
 * Filtro de Habeas Data (Ley 1581) para todo lo que se envía a Sentry: quita
 * cookies, cuerpos y query strings de las peticiones, el usuario, y tapa en
 * cualquier texto cédulas, teléfonos, correos y tokens. Puro, para probarlo.
 */

export const FILTERED = "[Filtered]";

/** Claves cuyo valor nunca sale, se llamen como se llamen dentro del objeto. */
const SENSITIVE_KEY =
  /c[ée]dula|document|phone|tel[ée]fono|celular|mobile|email|correo|token|secret|password|contrase|authorization|cookie|session|signature|integrity|api[-_]?key|otp|body/i;

/** Cabeceras que sí sirven para depurar y no identifican a nadie. */
const SAFE_HEADERS = new Set(["user-agent", "content-type", "accept-language"]);

const TEXT_RULES: [RegExp, string][] = [
  // Tokens: Bearer, JWT y llaves de Wompi.
  [/\bBearer\s+[^\s"',]+/gi, `Bearer ${FILTERED}`],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, FILTERED],
  [/\b(?:pub|prv)_(?:test|prod)_\w+/g, FILTERED],
  [/\b(?:test|prod)_(?:integrity|events)_\w+/g, FILTERED],
  // Query strings (pueden llevar tokens o datos del formulario).
  [/(\b(?:https?:\/\/|\/)[^\s?#"']*)\?[^\s#"']*/g, `$1?${FILTERED}`],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, FILTERED],
  // Celulares colombianos, con o sin indicativo y separadores.
  [/(?<![\w-])(?:\+?57[\s-]?)?3\d{2}[\s-]?\d{3}[\s-]?\d{4}(?![\w-])/g, FILTERED],
  // Cédulas: 6 a 10 dígitos, o con puntos de miles. No toca montos con «$» ni partes de UUID.
  [/(?<![\w.$-])(?<!\$\s)(?:\d{6,10}|\d{1,3}(?:\.\d{3}){2,3})(?![\w.-])/g, FILTERED],
];

export function scrubText(text: string): string {
  return TEXT_RULES.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);
}

function stripQuery(url: string): string {
  const i = url.search(/[?#]/);
  return i === -1 ? url : url.slice(0, i);
}

type Json = unknown;

/** Recorre objetos y listas: tapa claves sensibles y limpia cada texto. */
export function scrubValue(value: Json, depth = 0): Json {
  if (typeof value === "string") return scrubText(value);
  if (depth > 8 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => scrubValue(v, depth + 1));
  const out: Record<string, Json> = {};
  for (const [key, v] of Object.entries(value)) {
    out[key] = SENSITIVE_KEY.test(key) ? FILTERED : scrubValue(v, depth + 1);
  }
  return out;
}

function scrubRecord<T>(value: T | undefined): T | undefined {
  return value === undefined ? undefined : (scrubValue(value) as T);
}

export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb {
  const data = scrubRecord(breadcrumb.data);
  if (data && typeof data.url === "string") data.url = stripQuery(data.url);
  return {
    ...breadcrumb,
    message: breadcrumb.message === undefined ? undefined : scrubText(breadcrumb.message),
    data,
  };
}

function withoutVars<F extends { vars?: unknown }>(frame: F): F {
  const copy = { ...frame };
  delete copy.vars;
  return copy;
}

export function scrubEvent<T extends Event>(event: T): T {
  const { request } = event;
  const headers = request?.headers
    ? Object.fromEntries(Object.entries(request.headers).filter(([key]) => SAFE_HEADERS.has(key.toLowerCase())))
    : undefined;

  return {
    ...event,
    user: undefined,
    message: event.message === undefined ? undefined : scrubText(event.message),
    logentry: event.logentry
      ? { message: event.logentry.message && scrubText(event.logentry.message), params: scrubRecord(event.logentry.params) }
      : undefined,
    transaction: event.transaction === undefined ? undefined : scrubText(event.transaction),
    // Sin cookies, cuerpo, query string ni variables de entorno.
    request: request
      ? { method: request.method, url: request.url === undefined ? undefined : stripQuery(request.url), headers }
      : undefined,
    exception: event.exception && {
      ...event.exception,
      values: event.exception.values?.map((ex) => ({
        ...ex,
        value: ex.value === undefined ? undefined : scrubText(ex.value),
        stacktrace: ex.stacktrace && {
          ...ex.stacktrace,
          // Las variables locales de cada marco pueden tener cualquier dato.
          frames: ex.stacktrace.frames?.map(withoutVars),
        },
      })),
    },
    breadcrumbs: event.breadcrumbs?.map(scrubBreadcrumb),
    extra: scrubRecord(event.extra),
    tags: scrubRecord(event.tags),
    contexts: scrubRecord(event.contexts),
    spans: event.spans?.map((span) => ({
      ...span,
      description: span.description === undefined ? undefined : scrubText(span.description),
      data: scrubRecord(span.data),
    })),
  };
}
