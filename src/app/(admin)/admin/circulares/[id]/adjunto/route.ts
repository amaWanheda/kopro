import { CIRCULAR_PDF_MAX_BYTES } from "@/config/circulars";
import { hasRole, STAFF_ROLES, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { getStaffSession, requireProjectSession } from "@/server/auth/staff-session";
import { cleanPdfFileName, isPdf, isSameOriginRequest, pdfDownloadHeaders, readBodyLimited } from "@/server/circular-pdf";
import { isProjectDraft, setCircularPdf, staffCircularPdf } from "@/server/circulars";
import { safeErrorDetail, UserError } from "@/server/errors";
import { isSectionOpen } from "@/server/sections";
import { ForbiddenError } from "@/server/session";

/**
 * PDF de una circular del proyecto de la sesión.
 *
 * - GET: lo descarga (todos los roles del panel, cualquier estado). Lo de otro
 *   proyecto responde 404, igual que lo inexistente.
 * - POST: lo pone o lo cambia en un borrador (superadmin y admin). Va por esta
 *   ruta y no por una server action para no subir el límite de 1 MB de las
 *   acciones. El cuerpo es el archivo tal cual; el nombre llega en
 *   `X-File-Name` (codificado con `encodeURIComponent`) y el proyecto que
 *   mostraba la pantalla en `X-Project-Id`. Exige que la petición salga de la
 *   propia app, lee el cuerpo cortándolo al pasar de 4 MB (sin fiarse de
 *   `Content-Length`) y comprueba por el contenido que sea un PDF.
 *
 * Con la sección cerrada, las dos responden 404 sin leer datos.
 */

const json = (status: number, body: { ok: boolean; error?: string }) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const NOT_A_DRAFT = "La circular no existe o ya no es un borrador.";
const TOO_LARGE = "El PDF puede pesar máximo 4 MB.";

export async function GET(_request: Request, { params }: RouteContext<"/admin/circulares/[id]/adjunto">): Promise<Response> {
  if (!isSectionOpen("circulares")) return new Response("No encontrado.", { status: 404 });
  const session = await requireProjectSession(STAFF_ROLES).catch((error: unknown) => {
    if (error instanceof ForbiddenError) return null;
    throw error;
  });
  if (!session) return new Response(new ForbiddenError().message, { status: 403 });
  const { id } = await params;
  const file = await staffCircularPdf(getDb(), session, id);
  if (!file) return new Response("No encontrado.", { status: 404 });
  return new Response(new Uint8Array(file.pdf), { headers: pdfDownloadHeaders(file.fileName) });
}

function fileNameHeader(request: Request): string | null {
  const raw = request.headers.get("x-file-name");
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export async function POST(request: Request, { params }: RouteContext<"/admin/circulares/[id]/adjunto">): Promise<Response> {
  if (!isSectionOpen("circulares")) return json(404, { ok: false, error: "No encontrado." });
  if (!isSameOriginRequest(request)) return json(403, { ok: false, error: "Solicitud no permitida." });
  const staff = await getStaffSession();
  if (!staff) return json(401, { ok: false, error: "Tu sesión terminó. Vuelve a ingresar." });
  if (!hasRole(staff.role, WRITE_ROLES) || staff.projectId === null) return json(403, { ok: false, error: new ForbiddenError().message });
  if (request.headers.get("x-project-id") !== staff.projectId) {
    return json(409, { ok: false, error: "El proyecto activo cambió. Recarga la página y revisa antes de guardar." });
  }
  const session = { ...staff, projectId: staff.projectId };
  const { id } = await params;
  const db = getDb();
  // Antes de leer el cuerpo: no se recibe un archivo para algo que no es un borrador del proyecto.
  if (!(await isProjectDraft(db, session, id))) return json(404, { ok: false, error: NOT_A_DRAFT });

  // Si el propio cliente declara más de 4 MB, ni se lee; si declara menos, igual se corta al pasar el límite.
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > CIRCULAR_PDF_MAX_BYTES) return json(413, { ok: false, error: TOO_LARGE });
  const body = await readBodyLimited(request.body, CIRCULAR_PDF_MAX_BYTES);
  if (!body.ok) return body.reason === "too_large" ? json(413, { ok: false, error: TOO_LARGE }) : json(400, { ok: false, error: "Elige un archivo PDF." });
  if (!isPdf(body.file)) return json(415, { ok: false, error: "El archivo no es un PDF válido." });

  try {
    await setCircularPdf(db, session, id, { fileName: cleanPdfFileName(fileNameHeader(request)), pdf: body.file });
    return json(200, { ok: true });
  } catch (error) {
    if (error instanceof UserError) return json(409, { ok: false, error: error.message });
    console.error(`[panel] falló uploadCircularPdf: ${safeErrorDetail(error)}`);
    return json(500, { ok: false, error: "No pudimos guardar el PDF. Intenta de nuevo." });
  }
}
