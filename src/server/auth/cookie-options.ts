/**
 * Cookie de la sesión del residente. Distinta de la de la administración
 * (`kopro.session_token`, de Better Auth): una nunca sirve en el lugar de la otra.
 * Sin `server-only`: también la lee `src/proxy.ts`.
 */
export const RESIDENT_SESSION_COOKIE = "kopro_resident_session";

/** httpOnly: el navegador no la lee; solo viaja al servidor. */
export const RESIDENT_SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax",
  path: "/",
} as const;
