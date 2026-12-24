import { getDb } from "@/db/client";
import { isAuthorizedCron } from "@/server/cron-auth";
import { syncIbcRates } from "@/server/ibc-sync";

/**
 * Sincronización diaria del IBC (8:00 de Bogotá, `vercel.json`). Protegida con
 * `CRON_SECRET`: `Authorization: Bearer <CRON_SECRET>`. En Hostinger, el
 * programador de tareas llama a esta misma ruta con esa cabecera. Es dinámica:
 * lee las cabeceras de cada petición.
 */
export async function GET(request: Request): Promise<Response> {
  if (!isAuthorizedCron(request.headers.get("authorization"))) {
    return Response.json({ error: "No autorizado." }, { status: 401 });
  }
  const result = await syncIbcRates(getDb());
  return Response.json(result, { status: result.status === "ok" ? 200 : 502 });
}
