/**
 * Cookies de sesión de Supabase: httpOnly porque solo el servidor las usa
 * (no hay cliente de Supabase en el navegador).
 */
export const SUPABASE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax",
  path: "/",
} as const;
