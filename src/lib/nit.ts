/** Pesos de la DIAN para el dígito de verificación, desde el dígito de la derecha. */
const WEIGHTS = [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71];

/** Dígito de verificación de un NIT (algoritmo de la DIAN, módulo 11). */
export function nitCheckDigit(nit: string): number {
  if (!/^\d{1,15}$/.test(nit)) throw new RangeError(`NIT inválido: ${nit}`);
  const sum = [...nit].reverse().reduce((total, d, i) => total + Number(d) * (WEIGHTS[i] ?? 0), 0);
  const rest = sum % 11;
  return rest > 1 ? 11 - rest : rest;
}

/** `902122046-4` con dígito de verificación correcto. */
export function isValidNit(value: string): boolean {
  const m = /^(\d{6,15})-(\d)$/.exec(value);
  return m !== null && nitCheckDigit(m[1] ?? "") === Number(m[2]);
}

/** `902122046-4` → `902.122.046-4`. */
export function formatNit(value: string): string {
  const [number = "", digit] = value.split("-");
  const grouped = number.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return digit === undefined ? grouped : `${grouped}-${digit}`;
}
