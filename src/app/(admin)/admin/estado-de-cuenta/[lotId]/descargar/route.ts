import type { NextRequest } from "next/server";

import { brand } from "@/config/brand";
import { EXPORT_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { todayInBogota } from "@/lib/dates";
import { parseStatementPeriod } from "@/lib/validation/account-statement";
import { staffStatementForDownload, StatementUnavailableError } from "@/server/account-statement";
import { renderStatementPdf, statementFileName } from "@/server/account-statement-pdf";
import { requireProjectSession } from "@/server/auth/staff-session";
import { isSectionOpen } from "@/server/sections";
import { ForbiddenError } from "@/server/session";

/**
 * PDF del estado de cuenta de un lote del proyecto de la sesión. Solo los roles
 * que exportan (el consejo ve la pantalla, pero no descarga). Queda en `audit_log`.
 * Con la sección cerrada responde 404 sin leer datos.
 */
export async function GET(request: NextRequest, { params }: RouteContext<"/admin/estado-de-cuenta/[lotId]/descargar">): Promise<Response> {
  if (!isSectionOpen("estado-de-cuenta")) return new Response("No encontrado.", { status: 404 });
  const session = await requireProjectSession(EXPORT_ROLES).catch((error: unknown) => {
    if (error instanceof ForbiddenError) return null;
    throw error;
  });
  if (!session) return new Response(new ForbiddenError().message, { status: 403 });
  const { lotId } = await params;
  const today = todayInBogota();
  const period = parseStatementPeriod(Object.fromEntries(request.nextUrl.searchParams), today);
  try {
    const statement = await staffStatementForDownload(getDb(), session, lotId, period, today);
    return pdfResponse(await renderStatementPdf(statement, brand), statementFileName(statement));
  } catch (error) {
    if (error instanceof StatementUnavailableError) return new Response(error.message, { status: error.status });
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
