import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    react(),
    {
      name: "no-host-editor",
      configureServer({ middlewares }) {
        // A preview on another device must not launch an editor on the Mac.
        middlewares.use("/__open-in-editor", (_req, res) => res.writeHead(404).end());
      },
    },
  ],
  server: { cors: false, fs: { allow: [import.meta.dirname] } },
  test: { include: ["src/**/*.test.ts", "lint/**/*.test.ts", "bench/**/*.test.ts"] },
});
