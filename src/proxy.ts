import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";

import { ADMIN_FORGOT_PASSWORD_PATH, ADMIN_LOGIN_PATH, IDLE_LOGOUT_REASON, RESIDENT_LOGIN_PATH } from "@/config/auth";
import { AUTH_COOKIE_PREFIX } from "@/server/auth/better-auth";
import { RESIDENT_SESSION_COOKIE } from "@/server/auth/cookie-options";
import { getProxyAuth } from "@/server/auth/staff-auth";
import { safeErrorDetail } from "@/server/errors";

/**
 * Primera barrera antes de renderizar (la definitiva la hacen
 * `requireStaffSession`, `requireResidentSession` y cada server action):
 * - Panel: valida la sesión de Better Auth y la renueva (los Server Components
 *   no pueden escribir cookies). Sin sesión, o vencida por inactividad, al ingreso.
 * - Portal: sin cookie de sesión del residente, al ingreso. La sesión (vigencia,
 *   proyecto activo, residente asociado al lote) la comprueba la base en cada
 *   petición, en `requireResidentSession`. La cookie del panel no cuenta aquí.
 */
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (/^\/admin(\/|$)/.test(pathname)) {
    const isLoginPage = pathname === ADMIN_LOGIN_PATH || pathname === ADMIN_FORGOT_PASSWORD_PATH;
    return isLoginPage ? NextResponse.next({ request }) : staffGate(request);
  }
  if (/^\/portal(\/|$)/.test(pathname) && !request.cookies.get(RESIDENT_SESSION_COOKIE)?.value) {
    return NextResponse.redirect(new URL(RESIDENT_LOGIN_PATH, request.url));
  }
  return NextResponse.next({ request });
}

async function staffGate(request: NextRequest): Promise<NextResponse> {
  const hadSession = getSessionCookie(request, { cookiePrefix: AUTH_COOKIE_PREFIX }) !== null;
  let result;
  try {
    // getSession busca la sesión en la base y, si toca, alarga su vencimiento (inactividad).
    result = await getProxyAuth().api.getSession({ headers: request.headers, returnHeaders: true });
  } catch (error) {
    console.error(`[proxy] falló la sesión del panel: ${safeErrorDetail(error)}`);
    return redirectToAdminLogin(request);
  }

  if (!result.response) {
    // Había cookie pero la sesión ya no sirve: venció por inactividad o se cerró.
    const redirect = redirectToAdminLogin(request, hadSession ? IDLE_LOGOUT_REASON : undefined);
    for (const { name } of request.cookies.getAll()) {
      if (name.endsWith(`${AUTH_COOKIE_PREFIX}.session_token`)) redirect.cookies.delete(name);
    }
    return redirect;
  }
  const response = NextResponse.next({ request });
  for (const cookie of result.headers.getSetCookie()) response.headers.append("set-cookie", cookie);
  return response;
}

function redirectToAdminLogin(request: NextRequest, reason?: string): NextResponse {
  const url = new URL(ADMIN_LOGIN_PATH, request.url);
  if (reason) url.searchParams.set("motivo", reason);
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/", "/portal/:path*", "/admin/:path*"],
};
