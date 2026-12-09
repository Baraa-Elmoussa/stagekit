/// <reference types="node" />
// Build of the WP4 harness (an IIFE, loadable from file://). Never writes to frontend/dist:
//   npx vite build --config src/viewer/dev/vite.harness.config.ts --outDir <scratchpad dir>
import { fileURLToPath, URL } from "node:url";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vue()],
  assetsInclude: ["**/*.bin"],
  resolve: { alias: { "@": fileURLToPath(new URL("../..", import.meta.url)) } },
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
    __VUE_OPTIONS_API__: "true",
    __VUE_PROD_DEVTOOLS__: "false",
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
  },
  build: {
    emptyOutDir: true,
    minify: false,
    sourcemap: false,
    target: "es2022",
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    lib: {
      entry: fileURLToPath(new URL("./harness.ts", import.meta.url)),
      name: "skharness",
      formats: ["iife"],
      fileName: () => "harness.js",
    },
  },
});
