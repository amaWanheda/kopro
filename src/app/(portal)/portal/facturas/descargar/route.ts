import type { NextRequest } from "next/server";
import { ZodError } from "zod";

import { getDb } from "@/db/client";
import { getResidentSession } from "@/server/auth/resident-session";
import { UserError } from "@/server/errors";
import { DocumentNotFoundError, downloadDocument } from "@/server/invoicing/downloads";
import { ForbiddenError } from "@/server/session";

/**
 * Descarga del PDF o del ZIP de una factura o nota crédito del residente. El
 * proyecto, el lote y el residente salen de la sesión; de la URL solo el tipo, el
 * id y el formato. Queda en `audit_log`.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const session = await getResidentSession();
  if (!session) return new Response("Inicia sesión para descargar tus facturas.", { status: 401 });
  try {
    const file = await downloadDocument(getDb(), { kind: "resident", session }, Object.fromEntries(request.nextUrl.searchParams));
    return fileResponse(file);
  } catch (error) {
    return errorResponse(error);
  }
}

function fileResponse(file: { name: string; contentType: string; content: Buffer }): Response {
  return new Response(new Uint8Array(file.content), {
    headers: {
      "Content-Type": file.contentType,
      "Content-Disposition": `attachment; filename="${file.name}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function errorResponse(error: unknown): Response {
  if (error instanceof ZodError || error instanceof DocumentNotFoundError) {
    return new Response("El documento no existe o no está disponible.", { status: 404 });
  }
  if (error instanceof ForbiddenError) return new Response(error.message, { status: 403 });
  if (error instanceof UserError) return new Response(error.message, { status: 409 });
  throw error;
}
