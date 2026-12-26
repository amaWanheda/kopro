import { brand } from "@/config/brand";
import { EXPORT_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { todayInBogota } from "@/lib/dates";
import { requireProjectSession } from "@/server/auth/staff-session";
import { certificateFileName, renderCertificatePdf } from "@/server/peace-certificate-pdf";
import { CertificateUnavailableError, staffCertificateForDownload } from "@/server/peace-certificates";
import { isSectionOpen } from "@/server/sections";
import { ForbiddenError } from "@/server/session";

/**
 * PDF de un paz y salvo ya emitido del proyecto de la sesión. Solo los roles que
 * exportan, y solo si sigue vigente y el lote no debe nada. Queda en `audit_log`.
 * Con la sección cerrada responde 404 sin leer datos.
 */
export async function GET(_request: Request, { params }: RouteContext<"/admin/paz-y-salvo/certificados/[certificateId]/descargar">): Promise<Response> {
  if (!isSectionOpen("paz-y-salvo")) return new Response("No encontrado.", { status: 404 });
  const session = await requireProjectSession(EXPORT_ROLES).catch((error: unknown) => {
    if (error instanceof ForbiddenError) return null;
    throw error;
  });
  if (!session) return new Response(new ForbiddenError().message, { status: 403 });
  const { certificateId } = await params;
  try {
    const certificate = await staffCertificateForDownload(getDb(), session, certificateId, todayInBogota());
    return pdfResponse(await renderCertificatePdf(certificate, brand), certificateFileName(certificate));
  } catch (error) {
    if (error instanceof CertificateUnavailableError) return new Response(error.message, { status: error.status });
    if (error instanceof ForbiddenError) return new Response(error.message, { status: 403 });
    throw error;
  }
}

function pdfResponse(content: Buffer, name: string): Response {
  return new Response(new Uint8Array(content), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
