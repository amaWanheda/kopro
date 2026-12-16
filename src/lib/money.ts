/**
 * Utilidades de dinero. Los montos en COP siempre son enteros (pesos),
 * nunca decimales. Se acepta `number` entero seguro o `bigint`.
 */
export type CopAmount = number | bigint;

function assertInteger(amount: CopAmount): void {
  if (typeof amount === "number" && !Number.isSafeInteger(amount)) {
    throw new RangeError(`El monto debe ser un entero en pesos: ${amount}`);
  }
}

const copFormatter = new Intl.NumberFormat("es-CO", {
  maximumFractionDigits: 0,
  minimumFractionDigits: 0,
  useGrouping: "always",
});

const oneDecimalFormatter = new Intl.NumberFormat("es-CO", {
  maximumFractionDigits: 1,
});

/** Formatea un monto en COP como `$1.234.567` (sin decimales). */
export function formatCOP(amount: CopAmount): string {
  assertInteger(amount);
  const isNegative = amount < 0;
  const absolute = isNegative ? -amount : amount;
  const digits = copFormatter.format(absolute);
  return `${isNegative ? "-" : ""}$${digits}`;
}

/** Versión compacta para indicadores: `$12,5 M`, `$850 mil`. Solo para mostrar. */
export function formatCOPCompact(amount: CopAmount): string {
  assertInteger(amount);
  const value = Number(amount);
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs >= 1_000_000_000) {
    return `${sign}$${oneDecimalFormatter.format(abs / 1_000_000_000)} mil M`;
  }
  if (abs >= 1_000_000) {
    return `${sign}$${oneDecimalFormatter.format(abs / 1_000_000)} M`;
  }
  if (abs >= 1_000) {
    return `${sign}$${oneDecimalFormatter.format(abs / 1_000)} mil`;
  }
  return formatCOP(amount);
}
