/** Puertos del backend local de las pruebas e2e. Nunca se usa el Supabase real. */
const DB_PORT = 5645;
const AUTH_PORT = 5646;

export { AUTH_PORT, DB_PORT };
export const BACKEND_URL = `http://127.0.0.1:${AUTH_PORT}`;

/** Tiene prioridad sobre `.env.local`: todo son valores de prueba, no secretos. */
export const E2E_ENV = {
  // PGlite acepta una sola conexión y no responde la consulta de tipos inicial.
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres?max=1&fetch_types=false`,
  NEXT_PUBLIC_SUPABASE_URL: BACKEND_URL,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "e2e-publishable",
  SUPABASE_SECRET_KEY: "e2e-secret",
  DOCUMENT_HMAC_SECRET: "e2e-".repeat(8),
  RESIDENT_AUTH_EMAIL_DOMAIN: "residentes.test",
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
