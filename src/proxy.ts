import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

import { ADMIN_FORGOT_PASSWORD_PATH, ADMIN_LOGIN_PATH } from "@/config/auth";
import { SUPABASE_COOKIE_OPTIONS } from "@/server/auth/cookie-options";
import {
  activityCookieOptions,
  getActivityConfig,
  IDLE_LOGOUT_REASON,
  isActivityFresh,
  signActivity,
  STAFF_ACTIVITY_COOKIE,
} from "@/server/auth/staff-activity";
import { staffMetadataSchema } from "@/server/auth/staff-claims";

/**
 * Refresca la sesión de Supabase antes de renderizar, porque los Server
 * Components no pueden escribir cookies, y cierra el panel a quien no sea de la
 * administración. Es la primera barrera: la comprobación definitiva la hacen
 * `requireStaffSession`, `requireResidentSession` y cada server action.
 */
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const isLoginPage = pathname === ADMIN_LOGIN_PATH || pathname === ADMIN_FORGOT_PASSWORD_PATH;
  const needsStaff = /^\/admin(\/|$)/.test(pathname) && !isLoginPage;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) {
    return needsStaff ? redirectToAdminLogin(request) : NextResponse.next({ request });
  }

  let response = NextResponse.next({ request });
  const supabase = createServerClient(url, key, {
    cookieOptions: SUPABASE_COOKIE_OPTIONS,
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
        for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
      },
    },
  });

  // getClaims valida el JWT y, si venció, lo refresca y llama a setAll.
  const { data } = await supabase.auth.getClaims();
  if (!needsStaff) return response;

  const toLogin = (reason?: string) => {
    const redirect = redirectToAdminLogin(request, reason);
    // Conserva las cookies que Supabase haya refrescado o borrado.
    for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
    return redirect;
  };
  const userId = data?.claims.sub;
  if (!userId || !staffMetadataSchema.safeParse(data.claims.app_metadata).success) return toLogin();

  // Inactividad: pasado el plazo, se cierra la sesión en Supabase y se vuelve al ingreso.
  const activity = getActivityConfig();
  const now = new Date();
  if (!activity || !isActivityFresh(activity, request.cookies.get(STAFF_ACTIVITY_COOKIE)?.value, userId, now)) {
    await supabase.auth.signOut({ scope: "local" });
    const redirect = toLogin(IDLE_LOGOUT_REASON);
    redirect.cookies.delete(STAFF_ACTIVITY_COOKIE);
    return redirect;
  }
  response.cookies.set(STAFF_ACTIVITY_COOKIE, signActivity(activity, userId, now), activityCookieOptions(activity));
  return response;
}

function redirectToAdminLogin(request: NextRequest, reason?: string): NextResponse {
  const url = new URL(ADMIN_LOGIN_PATH, request.url);
  if (reason) url.searchParams.set("motivo", reason);
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/", "/portal/:path*", "/admin/:path*", "/restablecer/:path*"],
};
