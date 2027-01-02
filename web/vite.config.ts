import { defineConfig } from "vite";
import { serviceWorker } from "./pwa/plugin.ts";

// The page lives in web/; the shared package (contract, fixtures) is one level up.
export default defineConfig({
  root: import.meta.dirname,
  publicDir: "public",
  plugins: [serviceWorker()],
  server: { port: 5173, strictPort: false, fs: { allow: [".."] } },
  preview: { port: 4173 },
  build: {
    outDir: "dist", emptyOutDir: true,
    // The map, and the page that a shared ride's link opens.
    rolldownOptions: { input: { index: `${import.meta.dirname}/index.html`, "ride-page": `${import.meta.dirname}/r.html` } },
  },
});
