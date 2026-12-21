import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { PASSWORD_RESET_PATH } from "@/config/auth";
import { logLoginFailure } from "@/server/auth/login-service";
import { establishEmailLinkSession } from "@/server/auth/supabase";

const linkSchema = z.object({
  token_hash: z.string().min(1).max(512),
  type: z.enum(["recovery", "invite"]),
});

/**
 * Destino de los enlaces de invitación y de restablecimiento. Canjea el
 * `token_hash` en el servidor (sesión en cookies httpOnly) y lleva a fijar la
 * contraseña. Las plantillas de correo de Supabase deben apuntar aquí con
 * `?token_hash={{ .TokenHash }}&type=invite|recovery`.
 */
export async function GET(request: NextRequest) {
  const target = new URL(PASSWORD_RESET_PATH, request.url);
  const parsed = linkSchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) {
    target.searchParams.set("error", "enlace");
    return NextResponse.redirect(target);
  }
  try {
    await establishEmailLinkSession(parsed.data.type, parsed.data.token_hash);
  } catch (error) {
    logLoginFailure("passwordLink", error);
    target.searchParams.set("error", "enlace");
  }
  return NextResponse.redirect(target);
}
