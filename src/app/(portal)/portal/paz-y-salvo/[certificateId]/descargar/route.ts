import { brand } from "@/config/brand";
import { getDb } from "@/db/client";
import { todayInBogota } from "@/lib/dates";
import { getResidentSession } from "@/server/auth/resident-session";
import { certificateFileName, renderCertificatePdf } from "@/server/peace-certificate-pdf";
import { CertificateUnavailableError, residentCertificateForDownload } from "@/server/peace-certificates";
import { isSectionOpen } from "@/server/sections";

/**
 * PDF del paz y salvo del residente: solo uno del lote y el residente de la
 * sesión, vigente y con el lote sin deudas. Queda en `audit_log`. Con la
 * sección cerrada responde 404 sin leer datos.
 */
export async function GET(_request: Request, { params }: RouteContext<"/portal/paz-y-salvo/[certificateId]/descargar">): Promise<Response> {
  if (!isSectionOpen("paz-y-salvo")) return new Response("No encontrado.", { status: 404 });
  const session = await getResidentSession();
  if (!session) return new Response("Inicia sesión para descargar tu paz y salvo.", { status: 401 });
  const { certificateId } = await params;
  try {
    const certificate = await residentCertificateForDownload(getDb(), session, certificateId, todayInBogota());
    return new Response(new Uint8Array(await renderCertificatePdf(certificate, brand)), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${certificateFileName(certificate)}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (error instanceof CertificateUnavailableError) return new Response(error.message, { status: error.status });
    throw error;
  }
}
