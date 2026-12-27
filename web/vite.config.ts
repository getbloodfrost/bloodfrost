import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    minify: "esbuild",
    cssCodeSplit: false,
    assetsInlineLimit: 0,
    lib: {
      entry: resolve(__dirname, "src/main.ts"),
      name: "BloodfrostConsole",
      formats: ["iife"],
      fileName: () => "app.js",
    },
    rollupOptions: {
      output: {
        assetFileNames: (info) =>
          info.names && info.names.some((n) => n.endsWith(".css"))
            ? "app.css"
            : "[name][extname]",
      },
    },
  },
  esbuild: {
    keepNames: true,
    legalComments: "none",
  },
});
