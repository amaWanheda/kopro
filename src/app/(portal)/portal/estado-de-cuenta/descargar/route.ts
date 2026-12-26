import type { NextRequest } from "next/server";

import { brand } from "@/config/brand";
import { getDb } from "@/db/client";
import { todayInBogota } from "@/lib/dates";
import { parseStatementPeriod } from "@/lib/validation/account-statement";
import { residentStatementForDownload, StatementUnavailableError } from "@/server/account-statement";
import { renderStatementPdf, statementFileName } from "@/server/account-statement-pdf";
import { getResidentSession } from "@/server/auth/resident-session";
import { isSectionOpen } from "@/server/sections";

/**
 * PDF del estado de cuenta del residente. Proyecto y lote salen de la sesión;
 * de la URL solo el periodo. Queda en `audit_log`. Con la sección cerrada
 * responde 404 sin leer datos.
 */
export async function GET(request: NextRequest): Promise<Response> {
  if (!isSectionOpen("estado-de-cuenta")) return new Response("No encontrado.", { status: 404 });
  const session = await getResidentSession();
  if (!session) return new Response("Inicia sesión para descargar tu estado de cuenta.", { status: 401 });
  const today = todayInBogota();
  const period = parseStatementPeriod(Object.fromEntries(request.nextUrl.searchParams), today);
  try {
    const statement = await residentStatementForDownload(getDb(), session, period, today);
    return new Response(new Uint8Array(await renderStatementPdf(statement, brand)), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${statementFileName(statement)}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (error instanceof StatementUnavailableError) return new Response(error.message, { status: error.status });
    throw error;
  }
}
