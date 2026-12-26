import type { NextRequest } from "next/server";
import { serve } from "inngest/next";

import { gateFunctions, invoicingFunctions, maintenanceFunctions } from "@/server/jobs/functions";
import { getInngest } from "@/server/jobs/inngest";

/** Pasos que llaman a la DIAN (hasta 60 s por llamada): margen para cada petición de Inngest. */
export const maxDuration = 300;

type Handlers = ReturnType<typeof serve>;
let handlers: Handlers | null | undefined;

/**
 * Se arma en la primera petición (no al compilar). Sin automatización en este
 * entorno (faltan las llaves de Inngest) la ruta responde 503 sin cuerpo.
 */
function current(): Handlers | null {
  if (handlers === undefined) {
    const client = getInngest();
    handlers = client ? serve({ client, functions: [...invoicingFunctions(client), ...maintenanceFunctions(client), ...gateFunctions(client)] }) : null;
  }
  return handlers;
}

const unavailable = () => new Response(null, { status: 503 });

export async function GET(request: NextRequest, context: unknown): Promise<Response> {
  return current()?.GET(request, context) ?? unavailable();
}

export async function POST(request: NextRequest, context: unknown): Promise<Response> {
  return current()?.POST(request, context) ?? unavailable();
}

export async function PUT(request: NextRequest, context: unknown): Promise<Response> {
  return current()?.PUT(request, context) ?? unavailable();
}
