import { createRequire } from "node:module";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const require = createRequire(import.meta.url);
export default defineConfig({
  plugins: [react()],
  resolve: { alias: [{ find: /^react-dom\/client$/, replacement: require.resolve("react-dom/profiling") }] },
});
