import type { NextRequest } from "next/server";

import { getDb } from "@/db/client";
import { todayInBogota } from "@/lib/dates";
import { resolvePaymentFilters } from "@/lib/validation/payment-filters";
import { EXPORT_ROLES } from "@/config/roles";
import { requireProjectSession } from "@/server/auth/staff-session";
import { UserError } from "@/server/errors";
import { buildPaymentsWorkbook } from "@/server/payments/export-xlsx";
import { exportPaymentRecords } from "@/server/payments/records";
import { ForbiddenError } from "@/server/session";

/**
 * Exportación contable (.xlsx) de los pagos del filtro actual: hoja de pagos
 * con su imputación por cuota y hoja de ajustes y anulaciones. Solo
 * superadmin, admin y contador; queda en `audit_log`.
 */
export async function GET(request: NextRequest): Promise<Response> {
  try {
    const session = await requireProjectSession(EXPORT_ROLES);
    const { filters } = resolvePaymentFilters(Object.fromEntries(request.nextUrl.searchParams));
    const data = await exportPaymentRecords(getDb(), session, filters);
    const file = await buildPaymentsWorkbook(data);
    return new Response(new Uint8Array(file), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="pagos-${todayInBogota()}.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof ForbiddenError) return new Response(error.message, { status: 403 });
    if (error instanceof UserError) return new Response(error.message, { status: 400 });
    throw error;
  }
}
