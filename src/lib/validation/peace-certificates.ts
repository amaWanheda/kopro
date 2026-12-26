import { z } from "zod";

/** Ayuda del campo de la firma; el servidor valida lo mismo (`src/server/signature-png.ts`). */
export const SIGNATURE_HINT = "PNG de máximo 200 KB, entre 20 y 2000 píxeles de ancho y hasta 1000 de alto.";

/** Nombre y cargo del firmante del paz y salvo. La imagen se valida aparte, en el servidor. */
export const certificateSignerSchema = z.object({
  name: z.string().trim().min(3, "Escribe el nombre de quien firma.").max(120, "Máximo 120 caracteres."),
  title: z.string().trim().min(3, "Escribe el cargo de quien firma.").max(120, "Máximo 120 caracteres."),
});

export type CertificateSignerInput = z.infer<typeof certificateSignerSchema>;

export const peaceLotIdSchema = z.uuid("Lote inválido.");

export const certificateIdSchema = z.uuid();

/** Página de la lista de certificados emitidos (`?cpage=`): un valor inválido es la primera. */
export const certificatePageSchema = z.coerce.number().int().min(1).max(100_000).catch(1);
