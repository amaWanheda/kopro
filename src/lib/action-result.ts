/** Respuesta de toda server action del panel. `fields`: mensajes por campo del formulario. */
export type ActionResult<T = null> =
  | { ok: true; data: T }
  | { ok: false; error: string; fields?: Record<string, string> };
