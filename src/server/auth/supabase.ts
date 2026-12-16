import "server-only";

import { createServerClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";

import { SUPABASE_COOKIE_OPTIONS } from "./cookie-options";
import { getAuthEnv } from "./env";

/**
 * Fallo de Supabase Auth en un paso del ingreso. El mensaje solo lleva el paso
 * y el código de error de Supabase (sin correos, tokens ni datos personales),
 * así que se puede registrar.
 */
export class AuthProviderError extends Error {
  constructor(step: string, error: { code?: string; status?: number; name: string }) {
    super(`${step}: ${error.code ?? error.name}${error.status ? ` (HTTP ${error.status})` : ""}`);
    this.name = "AuthProviderError";
  }
}

/**
 * Cliente de Supabase con la sesión del usuario en cookies. Uno nuevo por
 * petición. En Server Components no se pueden escribir cookies: ahí el
 * refresco del token lo hace `src/proxy.ts`.
 */
export async function createSupabaseServerClient(): Promise<SupabaseClient> {
  // Primero las cookies: así el prerender se detiene aquí y no exige las variables de entorno.
  const cookieStore = await cookies();
  const env = getAuthEnv();
  return createServerClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
    cookieOptions: SUPABASE_COOKIE_OPTIONS,
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Llamado desde un Server Component: el proxy se encarga.
        }
      },
    },
  });
}

/**
 * Cliente administrativo (clave secreta). Solo servidor, nunca con la sesión
 * del usuario: se usa para crear y vincular usuarios de residentes.
 */
export function createSupabaseAdminClient(): SupabaseClient {
  const env = getAuthEnv();
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/** Correo interno del usuario de Auth de un residente. Nunca recibe correo. */
export function residentAuthEmail(residentId: string, domain: string): string {
  return `resident-${residentId}@${domain}`;
}

/**
 * Prepara el usuario de Supabase Auth de un residente ya verificado con el
 * código. `generateLink` crea el usuario si no existe y no envía correo.
 * Devuelve el id del usuario y un token de un solo uso para abrir la sesión.
 */
export async function prepareResidentAuthUser(input: {
  residentId: string;
  unitId: string;
}): Promise<{ userId: string; tokenHash: string }> {
  const env = getAuthEnv();
  const admin = createSupabaseAdminClient();
  const email = residentAuthEmail(input.residentId, env.RESIDENT_AUTH_EMAIL_DOMAIN);

  const { data: link, error: linkError } = await admin.auth.admin.generateLink({
    type: "magiclink",
    email,
  });
  if (linkError) throw new AuthProviderError("generateLink", linkError);

  const userId = link.user.id;
  // app_metadata solo lo escribe el servidor. La unidad elegida al ingresar
  // viaja ahí; el conjunto y el rol se vuelven a leer de la base en cada petición.
  const { error: updateError } = await admin.auth.admin.updateUserById(userId, {
    app_metadata: { kind: "resident", unit_id: input.unitId },
  });
  if (updateError) {
    throw new AuthProviderError("updateUserById", updateError);
  }
  return { userId, tokenHash: link.properties.hashed_token };
}

/** Canjea el token en el servidor y deja la sesión en cookies httpOnly de Supabase. */
export async function establishSession(tokenHash: string): Promise<void> {
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.verifyOtp({ type: "magiclink", token_hash: tokenHash });
  if (error) throw new AuthProviderError("verifyOtp", error);
}
