import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

import { SUPABASE_COOKIE_OPTIONS } from "@/server/auth/cookie-options";

/**
 * Refresca la sesión de Supabase antes de renderizar, porque los Server
 * Components no pueden escribir cookies. No decide permisos: eso lo hacen
 * `requireResidentSession` y cada server action en el servidor.
 */
export async function proxy(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return NextResponse.next({ request });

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
  await supabase.auth.getClaims();
  return response;
}

export const config = {
  matcher: ["/portal/:path*", "/ingresar"],
};
