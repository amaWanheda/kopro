import { NextResponse, type NextRequest } from "next/server";

import {
  PASSWORD_LINK_COOKIE,
  PASSWORD_LINK_COOKIE_MAX_AGE_SECONDS,
  PASSWORD_RESET_PATH,
} from "@/config/auth";
import { isTokenFormat } from "@/server/auth/password-links";

/**
 * Destino de los enlaces de invitación y de restablecimiento. No usa el enlace:
 * guarda el token en una cookie httpOnly y lleva a `/restablecer`, que lo valida.
 * Así abrirlo (o que lo abra un antivirus del correo) no lo gasta.
 */
export async function GET(request: NextRequest) {
  const target = new URL(PASSWORD_RESET_PATH, request.url);
  const token = request.nextUrl.searchParams.get("token") ?? "";
  const response = NextResponse.redirect(target);
  if (!isTokenFormat(token)) {
    response.cookies.delete(PASSWORD_LINK_COOKIE);
    return response;
  }
  response.cookies.set(PASSWORD_LINK_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: PASSWORD_RESET_PATH,
    maxAge: PASSWORD_LINK_COOKIE_MAX_AGE_SECONDS,
  });
  return response;
}
