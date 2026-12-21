/**
 * Áreas en m² como texto decimal exacto (así las entrega la base): se formatean
 * sin pasar por `float`. `"1234.50"` → `1.234,5 m²`
 */
export function formatArea(area: string): string {
  const [whole = "0", decimals = ""] = area.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, ".");
  const trimmed = decimals.replace(/0+$/, "");
  return `${grouped}${trimmed ? `,${trimmed}` : ""} m²`;
}

/** `"120.50"` → `120,5`, como se escribe en el formulario. */
export function areaToInput(area: string): string {
  const [whole = "0", decimals = ""] = area.split(".");
  const trimmed = decimals.replace(/0+$/, "");
  return trimmed ? `${whole},${trimmed}` : whole;
}
