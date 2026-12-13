import { defineConfig } from "vite";

// The page lives in web/; the shared package (contract, fixtures) is one level up.
export default defineConfig({
  root: import.meta.dirname,
  publicDir: "public",
  server: { port: 5173, strictPort: false, fs: { allow: [".."] } },
  preview: { port: 4173 },
  build: { outDir: "dist", emptyOutDir: true },
});
