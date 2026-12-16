/** Fechas siempre en la zona horaria de Colombia. */
export const TIME_ZONE = "America/Bogota";

const dateFormatter = new Intl.DateTimeFormat("es-CO", {
  timeZone: TIME_ZONE,
  day: "numeric",
  month: "short",
  year: "numeric",
});

const periodFormatter = new Intl.DateTimeFormat("es-CO", {
  timeZone: TIME_ZONE,
  month: "long",
  year: "numeric",
});

/** `16 de dic de 2026` */
export function formatDate(date: Date): string {
  return dateFormatter.format(date).replace(/\./g, "");
}

/** Periodo de facturación: `Diciembre de 2026`. */
export function formatPeriod(date: Date): string {
  const text = periodFormatter.format(date);
  return text.charAt(0).toUpperCase() + text.slice(1);
}
