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
    // Cada archivo crea su propia base MariaDB: con todos los núcleos a la vez, la base local se
    // satura y las pruebas agotan el tiempo. Se limita el paralelismo en vez de subir los tiempos.
    maxWorkers: "50%",
  },
});
