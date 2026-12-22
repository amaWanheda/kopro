import path from "node:path";

/** Puerto del backend local de las pruebas e2e (siembra de datos y Wompi simulado). */
const BACKEND_PORT = 5646;

/** Base MariaDB de las e2e (`kopro_test_e2e`): el backend la recrea con las migraciones en cada corrida. */
export const E2E_DB_SUFFIX = "e2e";
const testDatabaseUrl = new URL(
  process.env.TEST_DATABASE_URL ?? "mysql://kopro:kopro_dev@127.0.0.1:3306/kopro_test",
);
testDatabaseUrl.pathname = `${testDatabaseUrl.pathname}_${E2E_DB_SUFFIX}`;

export { BACKEND_PORT };

/** Carpeta (ignorada por git) donde la app de las e2e guarda los correos que envía. */
export const E2E_MAIL_DIR = path.resolve(".mail-outbox", "e2e");
export const BACKEND_URL = `http://127.0.0.1:${BACKEND_PORT}`;

/** Tiene prioridad sobre `.env.local`: todo son valores de prueba, no secretos. */
export const E2E_ENV = {
  DATABASE_URL: testDatabaseUrl.toString(),
  DOCUMENT_HMAC_SECRET: "e2e-".repeat(8),
  // Better Auth (administración) sobre la base de las e2e.
  BETTER_AUTH_SECRET: "e2e-better-auth-".repeat(3),
  STAFF_SESSION_IDLE_MINUTES: "480",
  // La app compilada corre con NODE_ENV=production: sin esto, enviar correo fallaría.
  MAIL_TRANSPORT: "file",
  MAIL_OUTBOX_DIR: E2E_MAIL_DIR,
  // Sesión del residente con los valores por defecto (explícitos para las e2e).
  RESIDENT_SESSION_MAX_HOURS: "168",
  RESIDENT_SESSION_IDLE_MINUTES: "480",
  LOGIN_ATTEMPT_WINDOW_MINUTES: "15",
  LOGIN_MAX_FAILURES_PER_IP: "1000",
  LOGIN_MAX_FAILURES_PER_TARGET: "5",
  APP_URL: "http://localhost:3100",
  // Wompi simulado: llaves de sandbox de mentira y la API en el backend local.
  WOMPI_ENV: "sandbox",
  NEXT_PUBLIC_WOMPI_PUBLIC_KEY: "pub_test_e2e",
  WOMPI_PRIVATE_KEY: "prv_test_e2e",
  WOMPI_INTEGRITY_SECRET: "test_integrity_e2e",
  WOMPI_EVENTS_SECRET: "test_events_e2e",
  WOMPI_API_BASE_URL: `${BACKEND_URL}/wompi/v1`,
};
