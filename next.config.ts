import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // No mostrar argumentos de server actions en la terminal: incluyen cédulas (Ley 1581).
  logging: { serverFunctions: false },
  partialPrefetching: true,
  // pdfkit lee sus métricas de fuentes del disco: se carga de node_modules, sin empaquetar.
  serverExternalPackages: ["pdfkit"],
  // Las fuentes y el logo del PDF de las facturas se leen del disco en el servidor.
  outputFileTracingIncludes: {
    "/*": ["./src/assets/fonts/**/*.ttf", "./public/brand/**/*"],
  },
  // El ingreso del residente es la portada: una sola entrada.
  // Service worker del portal (guía de PWA de Next.js): siempre la última versión y CSP estricta.
  headers: async () => [
    {
      source: "/sw.js",
      headers: [
        { key: "Content-Type", value: "application/javascript; charset=utf-8" },
        { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
        { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'" },
      ],
    },
  ],
  redirects: () => [{ source: "/ingresar", destination: "/", permanent: false }],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

// Sentry: sin NEXT_PUBLIC_SENTRY_DSN no se inicializa (ver src/lib/sentry/options.ts). Los mapas de
// fuente solo se suben si hay SENTRY_AUTH_TOKEN, SENTRY_ORG y SENTRY_PROJECT en el entorno de compilación.
export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.CI,
  telemetry: false,
  widenClientFileUpload: true,
  sourcemaps: { disable: !process.env.SENTRY_AUTH_TOKEN },
});
