// Build the plot harness (harness.ts + harness.html) into a directory outside the repository:
//   node frontend/src/plot/dev/build.mjs <outDir>
// then open file://<outDir>/harness.html?doc=slider_track_cursor in Chrome. Never writes to dist/.

import { copyFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";

const here = fileURLToPath(new URL(".", import.meta.url));
const src = resolve(here, "../..");
const frontend = resolve(src, "..");
const outDir = process.argv[2];
if (!outDir) throw new Error("usage: node build.mjs <outDir>");
if (resolve(outDir).startsWith(resolve(frontend, "dist"))) throw new Error("refusing to write into frontend/dist");

mkdirSync(outDir, { recursive: true });
await build({
  configFile: false,
  root: frontend,
  logLevel: "warn",
  plugins: [vue()],
  resolve: { alias: { "@": src } },
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
    __VUE_OPTIONS_API__: "true",
    __VUE_PROD_DEVTOOLS__: "false",
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
  },
  build: {
    outDir,
    emptyOutDir: false,
    minify: false,
    sourcemap: false,
    target: "es2022",
    lib: {
      entry: resolve(here, "harness.ts"),
      name: "plotHarness",
      formats: ["iife"],
      fileName: () => "harness.js",
      cssFileName: "harness",
    },
  },
});
copyFileSync(resolve(here, "harness.html"), resolve(outDir, "harness.html"));
console.log(`built ${resolve(outDir, "harness.html")}`);
