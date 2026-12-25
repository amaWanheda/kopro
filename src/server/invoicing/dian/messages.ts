/**
 * Textos de la DIAN que se guardan (dian_submissions, alertas): sin datos
 * personales. Las reglas pueden citar números de documento, así que toda serie
 * de 6 o más dígitos se oculta; los códigos de regla (`FAJ40`, `90`) se conservan.
 */
export function sanitizeDianText(value: string): string {
  return value
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\d{6,}/g, "[número]")
    .slice(0, 1000);
}

/** Regla 90 del anexo (8.1): «Documento procesado anteriormente». */
export function isAlreadyProcessed(messages: readonly string[]): boolean {
  return messages.some((m) => /Regla:?\s*90\b/i.test(m) || /procesado anteriormente/i.test(m));
}

/** Resumen corto de las reglas incumplidas para la alerta de la administración. */
export function rejectionSummary(messages: readonly string[], limit = 5): string {
  const rules = messages.filter((m) => /rechazo/i.test(m));
  const shown = (rules.length > 0 ? rules : messages).slice(0, limit);
  const more = (rules.length > 0 ? rules : messages).length - shown.length;
  return shown.join(" · ") + (more > 0 ? ` · y ${more} más` : "") || "sin detalle de reglas";
}
