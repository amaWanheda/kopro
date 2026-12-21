import { defineConfig, devices } from "@playwright/test";

import { BACKEND_URL, E2E_ENV } from "./tests/support/env";

const PORT = 3100;

export default defineConfig({
  testDir: "./tests",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "off",
    // Opcional: usar un Chromium ya instalado en vez del que descarga Playwright.
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
      : {},
  },
  projects: [
    { name: "escritorio", use: { ...devices["Desktop Chrome"] } },
    { name: "movil", use: { ...devices["Pixel 7"] } },
  ],
  webServer: [
    {
      command: "pnpm exec tsx --conditions=react-server tests/support/backend.ts",
      url: `${BACKEND_URL}/health`,
      reuseExistingServer: false,
    },
    {
      command: `pnpm build && pnpm start --port ${PORT}`,
      url: `http://localhost:${PORT}`,
      env: E2E_ENV,
      // Siempre uno propio: otro servidor podría estar conectado al Supabase real.
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
