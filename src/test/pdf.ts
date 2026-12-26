/** PDF mínimo válido para las pruebas: empieza con `%PDF-` y termina con `%%EOF`. */
export const SAMPLE_PDF = Buffer.from("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n", "latin1");
