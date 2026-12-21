import "server-only";

import { createServerClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { io } from "next/cache";
import { cookies } from "next/headers";

import { SUPABASE_COOKIE_OPTIONS } from "./cookie-options";
import { getAuthEnv, getStaffPasswordRedirectUrl } from "./env";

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
  // El cliente lee la hora para saber si la sesión venció: solo al atender la petición.
  await io();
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

/**
 * Cliente sin sesión con la clave publicable, en flujo implícito: los enlaces de
 * correo llevan `token_hash` y se canjean en el servidor, así que no dependen de
 * un `code_verifier` guardado en el navegador que pidió el enlace.
 */
function createSupabaseStatelessClient(): SupabaseClient {
  const env = getAuthEnv();
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false, flowType: "implicit" },
  });
}

/** Supabase envía el correo con el enlace para fijar una nueva contraseña. */
export async function sendPasswordResetEmail(email: string): Promise<void> {
  const { error } = await createSupabaseStatelessClient().auth.resetPasswordForEmail(email, {
    redirectTo: getStaffPasswordRedirectUrl(),
  });
  if (error) throw new AuthProviderError("resetPasswordForEmail", error);
}

/** Correo interno del usuario de Auth de un residente. Nunca recibe correo. */
export function residentAuthEmail(residentId: string, domain: string): string {
  return `resident-${residentId}@${domain}`;
}

/**
 * Prepara el usuario de Supabase Auth de un residente ya verificado. `generateLink` crea el usuario si no existe y no envía correo.
 * Devuelve el id del usuario y un token de un solo uso para abrir la sesión.
 */
export async function prepareResidentAuthUser(input: {
  projectId: string;
  residentId: string;
  lotId: string;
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
  // app_metadata solo lo escribe el servidor. El proyecto validado y
  // el lote elegido al ingresar viajan ahí; en cada petición se comprueban contra la base.
  const { error: updateError } = await admin.auth.admin.updateUserById(userId, {
    app_metadata: { role: "residente", project_id: input.projectId, lot_id: input.lotId },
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

/** Canjea el enlace de invitación o de restablecimiento y deja la sesión en cookies. */
export async function establishEmailLinkSession(
  type: "invite" | "recovery",
  tokenHash: string,
): Promise<void> {
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
  if (error) throw new AuthProviderError("verifyOtp", error);
}

/**
 * Comprueba la contraseña de un usuario sin tocar la sesión de las cookies: abre
 * una sesión aparte y la revoca enseguida. Solo para «Mi cuenta».
 */
export async function verifyStaffPassword(email: string, password: string): Promise<boolean> {
  const { data, error } = await createSupabaseStatelessClient().auth.signInWithPassword({ email, password });
  if (error?.code === "invalid_credentials") return false;
  if (error) throw new AuthProviderError("signInWithPassword", error);
  const { error: revokeError } = await createSupabaseAdminClient().auth.admin.signOut(
    data.session.access_token,
    "local",
  );
  if (revokeError) throw new AuthProviderError("admin.signOut", revokeError);
  return true;
}
