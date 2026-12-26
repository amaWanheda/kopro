import { STAFF_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { requireProjectSession } from "@/server/auth/staff-session";
import { maintenancePhoto } from "@/server/maintenance";
import { isSectionOpen } from "@/server/sections";
import { ForbiddenError } from "@/server/session";

/**
 * Foto de una orden del proyecto de la sesión (todos los roles del panel). Lo
 * de otro proyecto responde 404, igual que lo inexistente. Con la sección
 * cerrada responde 404 sin leer datos. Siempre JPEG (ya limpio), sin caché.
 */
export async function GET(_request: Request, { params }: RouteContext<"/admin/mantenimiento/[id]/fotos/[photoId]">): Promise<Response> {
  if (!isSectionOpen("mantenimiento")) return new Response("No encontrado.", { status: 404 });
  const session = await requireProjectSession(STAFF_ROLES).catch((error: unknown) => {
    if (error instanceof ForbiddenError) return null;
    throw error;
  });
  if (!session) return new Response(new ForbiddenError().message, { status: 403 });
  const { id, photoId } = await params;
  const jpeg = await maintenancePhoto(getDb(), session, id, photoId);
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
