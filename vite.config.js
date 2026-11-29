import { defineConfig } from "vite";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [],
  server: {
    host: "0.0.0.0",
    hmr: true, // Change this line to false disable auto-refreshing.
  },
  resolve: {
    alias: {
      "@paulkinlan/f": resolve(__dirname, "lib"),
    },
  },
  build: {
    lib: {
      formats: ["es"],
      entry: {
        index: resolve(__dirname, "lib/index.js"),
      },
    },
    rollupOptions: {
      // make sure to externalize deps that shouldn't be bundled
      // into your library
      external: ["@preact/signals-core", "@google/generative-ai", "openai"],
      output: {
        // Provide global variables to use in the UMD build
        // for externalized deps
        globals: {
          signalsCore: "@preact/signals-core",
        },
      },
    },
    sourcemap: true,
  },
  test: {
    include: ["tests/**/*.test.mjs"],
    environment: "node",
    testTimeout: 30000,
  },
});
