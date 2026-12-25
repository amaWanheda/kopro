import type { NextRequest } from "next/server";
import writeXlsxFile from "write-excel-file/node";

import { LOT_LOCATION_LABELS, LOT_STATUS_LABELS } from "@/config/lots";
import { EXPORT_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { todayInBogota } from "@/lib/dates";
import { lotFiltersSchema } from "@/lib/validation/lot";
import { requireProjectSession } from "@/server/auth/staff-session";
import { exportLots } from "@/server/lots";
import { ForbiddenError } from "@/server/session";

/**
 * Exporta los lotes del filtro actual: las columnas que acepta la importación
 * y el nombre del residente (la importación ignora esa columna).
 */
export async function GET(request: NextRequest): Promise<Response> {
  try {
    const session = await requireProjectSession(EXPORT_ROLES);
    const filters = lotFiltersSchema.parse(Object.fromEntries(request.nextUrl.searchParams));
    const rows = await exportLots(getDb(), session, filters);

    const header = ["Manzana", "Lote", "Área m²", "Ubicación", "Estado", "Residente"].map((value) => ({
      value,
      fontWeight: "bold" as const,
    }));
    const file = await writeXlsxFile(
      [
        header,
        ...rows.map((r) => [
          { value: r.blockNumber },
          { value: r.lotNumber },
          // Máximo 10 cifras significativas: cabe exacto en una celda numérica.
          { value: Number(r.areaM2), format: "#,##0.00" },
          { value: LOT_LOCATION_LABELS[r.location] },
          { value: LOT_STATUS_LABELS[r.status] },
          r.status === "sold" ? { value: r.residentName ?? "Falta residente" } : null,
        ]),
      ],
      {
        sheet: "Lotes",
        columns: [{ width: 12 }, { width: 12 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 32 }],
      },
    ).toBuffer();

    return new Response(new Uint8Array(file), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="lotes-${todayInBogota()}.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof ForbiddenError) return new Response(error.message, { status: 403 });
    throw error;
  }
}
