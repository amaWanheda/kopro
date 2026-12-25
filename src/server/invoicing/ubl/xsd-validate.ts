import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Validación contra los XSD oficiales de la caja de herramientas de la DIAN
 * (UBL 2.1 + extensiones DIAN) con `xmllint`. La usan las pruebas y el script
 * manual de envío al set de pruebas; no se usa al atender peticiones.
 */

const XSD = fileURLToPath(new URL("./xsd/invoice-with-dian-extensions.xsd", import.meta.url));

export const hasXmllint = (): boolean => !spawnSync("xmllint", ["--version"]).error;

/**
 * Defecto conocido del XSD de la DIAN: enumera tipos de documento en `@schemeID` de
 * `ProviderID` y `AuthorizationProviderID`, pero el anexo (FAB19-FAB23, FAB34: «DV
 * de DIAN 4») exige ahí el dígito de verificación. El ejemplo oficial de la caja de
 * herramientas (`Generica.xml`) falla igual. Manda el anexo: solo se toleran esos dos.
 */
const KNOWN_XSD_DEFECT =
  /element (ProviderID|AuthorizationProviderID): Schemas validity error : Element '\{dian:gov:co:facturaelectronica:Structures-2-1\}\1', attribute 'schemeID': \[facet 'enumeration'\] The value '\d' is not an element of the set/;

export type XsdValidation = {
  /** Sin más errores que los dos defectos conocidos del XSD. */
  ok: boolean;
  /** Errores que no son el defecto conocido (vacío si `ok`). */
  errors: string[];
  /** Cuántos errores fueron el defecto conocido. */
  knownDefects: number;
};

export function validateInvoiceXsd(xml: string): XsdValidation {
  const dir = mkdtempSync(join(tmpdir(), "kopro-ubl-"));
  try {
    const file = join(dir, "invoice.xml");
    writeFileSync(file, xml);
    const result = spawnSync("xmllint", ["--noout", "--nonet", "--schema", XSD, file], { encoding: "utf8" });
    if (result.error) throw new Error("No se pudo ejecutar xmllint para validar contra los XSD.");
    const lines = result.stderr
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && line !== `${file} validates` && line !== `${file} fails to validate`)
      .map((line) => line.replaceAll(file, "factura.xml"));
    const errors = lines.filter((line) => !KNOWN_XSD_DEFECT.test(line));
    const knownDefects = lines.length - errors.length;
    return { ok: errors.length === 0 && knownDefects <= 2, errors, knownDefects };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
