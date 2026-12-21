/**
 * Versión del texto de autorización de tratamiento de datos (Ley 1581) que el
 * residente acepta al ingresar. Cámbiala cuando cambie el texto o la política.
 */
export const DATA_CONSENT_VERSION = "ingreso-v1";

/** La misma autorización, cuando la registra la administración desde el panel. */
export const ADMIN_CONSENT_VERSION = "administracion-v1";

/**
 * Último proyecto elegido en este navegador (solo el id, no es sensible). Sirve
 * para preseleccionarlo en el ingreso; nunca para decidir permisos.
 */
export const LAST_PROJECT_COOKIE = "last_project";
export const LAST_PROJECT_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

/**
 * Único mensaje ante cualquier fallo del ingreso: datos que no coinciden,
 * proyecto inactivo, demasiados intentos o un error interno.
 */
export const LOGIN_ERROR =
  "No pudimos completar el ingreso. Revisa tus datos o intenta de nuevo en unos minutos.";

/** La portada es el ingreso del residente. */
export const RESIDENT_LOGIN_PATH = "/";
export const ADMIN_LOGIN_PATH = "/admin/ingresar";
export const ADMIN_FORGOT_PASSWORD_PATH = "/admin/ingresar/olvide";
/** Donde la administración fija su contraseña (tras una invitación o un restablecimiento). */
export const PASSWORD_RESET_PATH = "/restablecer";
