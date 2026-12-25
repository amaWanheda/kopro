import "server-only";

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Entrega al adquiriente del paquete de una factura o nota crédito aceptada (el
 * ZIP con el AttachedDocument y el PDF, anexo 9.1). El proveedor real (correo)
 * llega en la Fase 4b; mientras tanto, en desarrollo se escribe el ZIP en una
 * carpeta local ignorada por git, y fuera de desarrollo no hay proveedor: la
 * entrega se queda en `pending_delivery`.
 *
 * El paquete lleva datos personales (nombre y cédula del adquiriente): el
 * proveedor no los escribe en logs ni en errores.
 */
export type DeliveryPackage = {
  projectId: string;
  /** `factura` o `nota crédito` + número, para el asunto del mensaje. */
  documentLabel: string;
  zipName: string;
  zip: Buffer;
};

export interface InvoiceDelivery {
  /** Nombre del canal que queda en `document_deliveries.channel`. */
  readonly channel: string;
  deliver(pkg: DeliveryPackage): Promise<void>;
}

/** Carpeta local de las entregas de desarrollo (en `.gitignore`). */
export const LOCAL_DELIVERY_DIR = ".deliveries";

/** Desarrollo: escribe el ZIP en `.deliveries/<proyecto>/<zip>`. Reescribirlo da el mismo archivo. */
export function localDevDelivery(root: string = path.join(process.cwd(), LOCAL_DELIVERY_DIR)): InvoiceDelivery {
  return {
    channel: "local_dev",
    async deliver(pkg) {
      if (!/^[0-9a-f-]{36}$/.test(pkg.projectId) || !/^z[0-9A-F]{23}\.zip$/.test(pkg.zipName)) {
        throw new Error("Nombre de entrega no válido.");
      }
      const dir = path.join(root, pkg.projectId);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, pkg.zipName), pkg.zip);
    },
  };
}

/** Proveedor de este entorno: la carpeta local solo en desarrollo; en otro caso, ninguno (Fase 4b). */
export function defaultInvoiceDelivery(env: Record<string, string | undefined> = process.env): InvoiceDelivery | null {
  return env.NODE_ENV === "production" ? null : localDevDelivery();
}
