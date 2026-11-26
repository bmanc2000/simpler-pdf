import { defineConfig } from "vite";

export default defineConfig({
  root: "src",
  base: "./",
  publicDir: "../public",
  build: {
    outDir: "../dist/renderer",
    emptyOutDir: true,
    target: "esnext",
    chunkSizeWarningLimit: 2048,
  },
  server: { port: 5173, strictPort: true },
});
