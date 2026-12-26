import { getDb } from "@/db/client";
import { getResidentSession } from "@/server/auth/resident-session";
import { residentPhoto } from "@/server/pqr";
import { isSectionOpen } from "@/server/sections";

/**
 * Foto de una PQR del residente y el lote de la sesión. Lo ajeno (otro lote,
 * otro residente del mismo lote u otro proyecto) responde 404, igual que lo
 * inexistente. Con la sección cerrada responde 404 sin leer datos.
 */
export async function GET(_request: Request, { params }: RouteContext<"/portal/pqr/[id]/fotos/[photoId]">): Promise<Response> {
  if (!isSectionOpen("pqr")) return new Response("No encontrado.", { status: 404 });
  const session = await getResidentSession();
  if (!session) return new Response("Inicia sesión para ver esta foto.", { status: 401 });
  const { id, photoId } = await params;
  const jpeg = await residentPhoto(getDb(), session, id, photoId);
  if (!jpeg) return new Response("No encontrado.", { status: 404 });
  return new Response(new Uint8Array(jpeg), {
    headers: {
      "Content-Type": "image/jpeg",
      "Content-Disposition": "inline",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
    },
  });
}
