import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "server-only": fileURLToPath(new URL("./src/test/server-only-stub.ts", import.meta.url)),
    },
  },
  test: {
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    environment: "node",
    globalSetup: ["./src/test/global-setup.ts"],
    // Cada proceso crea y migra su propia base MariaDB al empezar, y el DDL de MariaDB va casi en
    // serie: con 6 procesos a la vez la creación pasaba de 120 s y las pruebas agotaban el tiempo.
    // Con 3 procesos cabe con holgura. Se limita el paralelismo en vez de subir los tiempos.
    maxWorkers: 3,
  },
});
