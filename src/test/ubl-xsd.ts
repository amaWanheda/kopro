import { expect } from "vitest";

import { hasXmllint as xmllintAvailable, validateInvoiceXsd } from "@/server/invoicing/ubl/xsd-validate";

export const hasXmllint = xmllintAvailable();

/** Valida contra los XSD oficiales: sin errores salvo los dos defectos conocidos del XSD de la DIAN. */
export function validateAgainstXsd(xml: string): void {
  const result = validateInvoiceXsd(xml);
  expect(result.errors).toEqual([]);
  expect(result.knownDefects).toBe(2);
}
