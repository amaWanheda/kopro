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

/** Centavos por peso. Wompi recibe y reporta los montos en centavos (`amount_in_cents`). */
const CENTS_PER_PESO = 100n;

/** Mayor monto en pesos cuyo valor en centavos sigue siendo un entero seguro de JavaScript. */
export const MAX_COP_FOR_CENTS = Number(BigInt(Number.MAX_SAFE_INTEGER) / CENTS_PER_PESO);

/**
 * Pesos enteros → centavos para Wompi (`amount_in_cents`). Multiplica con
 * `bigint`, nunca con decimales. Solo montos de pago: enteros positivos.
 */
export function copToCents(amount: CopAmount): number {
  assertInteger(amount);
  const pesos = BigInt(amount);
  if (pesos <= 0n) {
    throw new RangeError(`El monto a pagar debe ser mayor que cero: ${amount}`);
  }
  const cents = pesos * CENTS_PER_PESO;
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError(`El monto supera el máximo admitido: ${amount}`);
  }
  return Number(cents);
}

/**
 * Centavos de Wompi → pesos enteros. Rechaza fracciones de peso: en COP no
 * hay centavos, y un monto así no debe tomarse como pagado.
 */
export function centsToCop(cents: number): number {
  if (!Number.isSafeInteger(cents) || cents < 0) {
    throw new RangeError(`Centavos inválidos: ${cents}`);
  }
  const value = BigInt(cents);
  if (value % CENTS_PER_PESO !== 0n) {
    throw new RangeError(`El monto tiene fracciones de peso: ${cents}`);
  }
  return Number(value / CENTS_PER_PESO);
}
