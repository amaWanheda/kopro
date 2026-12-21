import { WRITE_ROLES } from "@/config/roles";
import { requireProjectSession } from "@/server/auth/staff-session";
import { residentTemplate } from "@/server/resident-import";
import { ForbiddenError } from "@/server/session";

/** Plantilla de Excel para importar residentes: solo los títulos de las columnas. */
export async function GET(): Promise<Response> {
  try {
    await requireProjectSession(WRITE_ROLES);
    return new Response(new Uint8Array(await residentTemplate()), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": 'attachment; filename="plantilla-residentes.xlsx"',
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof ForbiddenError) return new Response(error.message, { status: 403 });
    throw error;
  }
}
