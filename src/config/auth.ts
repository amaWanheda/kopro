import { dataPolicy } from "./data-policy";

/**
 * Versión de la autorización de tratamiento de datos (Ley 1581) que el residente
 * acepta en el portal, en su primer ingreso. Sale de la versión de la política:
 * al subirla en `data-policy.ts`, todos vuelven a ver la pantalla de autorización.
 */
export const DATA_CONSENT_VERSION = `ingreso-politica-${dataPolicy.version}`;

/**
 * La autorización registrada por la administración desde el panel. No basta para
 * el portal: el residente igual acepta la vigente en su primer ingreso.
 */
export const ADMIN_CONSENT_VERSION = `administracion-politica-${dataPolicy.version}`;

/** Pantalla de autorización: después de validar los datos y antes del portal. */
export const DATA_CONSENT_PATH = "/autorizacion";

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

/** Destino de los enlaces de invitación y de restablecimiento de los correos. */
export const PASSWORD_LINK_PATH = "/restablecer/confirmar";

/** Motivo en la URL del ingreso, para explicar por qué se cerró la sesión. */
export const IDLE_LOGOUT_REASON = "inactividad";

/**
 * Cookie httpOnly con el token del enlace mientras se crea la contraseña: así no
 * queda en la URL (historial, encabezado Referer).
 */
export const PASSWORD_LINK_COOKIE = "staff_password_link";
export const PASSWORD_LINK_COOKIE_MAX_AGE_SECONDS = 30 * 60;
