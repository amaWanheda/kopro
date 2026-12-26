import { getDb } from "@/db/client";
import { getResidentSession } from "@/server/auth/resident-session";
import { pdfDownloadHeaders } from "@/server/circular-pdf";
import { residentCircularPdf } from "@/server/circulars";
import { isSectionOpen } from "@/server/sections";

/**
 * PDF de una circular publicada que le llega al residente de la sesión (todo el
 * proyecto o la manzana de su lote). Lo ajeno (otra manzana u otro proyecto), lo
 * retirado y los borradores responden 404, igual que lo inexistente. Con la
 * sección cerrada responde 404 sin leer datos. Siempre como archivo, sin caché.
 */
export async function GET(_request: Request, { params }: RouteContext<"/portal/circulares/[id]/adjunto">): Promise<Response> {
  if (!isSectionOpen("circulares")) return new Response("No encontrado.", { status: 404 });
  const session = await getResidentSession();
  if (!session) return new Response("Inicia sesión para descargar este archivo.", { status: 401 });
  const { id } = await params;
  const file = await residentCircularPdf(getDb(), session, id);
  if (!file) return new Response("No encontrado.", { status: 404 });
  return new Response(new Uint8Array(file.pdf), { headers: pdfDownloadHeaders(file.fileName) });
}
