import type { NextRequest } from "next/server";
import { ZodError } from "zod";

import { STAFF_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { requireProjectSession } from "@/server/auth/staff-session";
import { UserError } from "@/server/errors";
import { DocumentNotFoundError, downloadDocument } from "@/server/invoicing/downloads";
import { ForbiddenError } from "@/server/session";

/**
 * Descarga del PDF o del ZIP de una factura o nota crédito aceptada del
 * proyecto de la sesión (admin, consejo, contador y superadmin). Queda en `audit_log`.
 */
export async function GET(request: NextRequest): Promise<Response> {
  try {
    const session = await requireProjectSession(STAFF_ROLES);
    const file = await downloadDocument(getDb(), { kind: "staff", session }, Object.fromEntries(request.nextUrl.searchParams));
    return new Response(new Uint8Array(file.content), {
      headers: {
        "Content-Type": file.contentType,
        "Content-Disposition": `attachment; filename="${file.name}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (error instanceof ZodError || error instanceof DocumentNotFoundError) {
      return new Response("El documento no existe o no está disponible.", { status: 404 });
    }
    if (error instanceof ForbiddenError) return new Response(error.message, { status: 403 });
    if (error instanceof UserError) return new Response(error.message, { status: 409 });
    throw error;
  }
}
