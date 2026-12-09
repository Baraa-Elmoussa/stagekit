/// <reference types="node" />
// Vite configuration of the stagekit runtime.
//
// `npm run build` is a library build that produces exactly two files in dist/: index.js (an IIFE
// defining window.stagekit, everything bundled, no code splitting, no external URL) and index.css
// (every asset inlined as a data URI; of the KaTeX fonts only the woff2 files are kept).
// `npm run build:runtime` also copies them into src/stagekit/runtime/ (the Python package data).
// `npm run dev` serves index.html, which loads a fixture: http://localhost:5173/?fixture=element_text

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { resolve } from "node:path";
import vue from "@vitejs/plugin-vue";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

const FIXTURES = fileURLToPath(new URL("../tests/fixtures/", import.meta.url));

/** Keep only the woff2 source of every @font-face of KaTeX (woff and ttf would triple the size). */
export function katexWoff2Only(): Plugin {
  return {
    name: "stagekit:katex-woff2-only",
    enforce: "pre",
    transform(code, id) {
      if (!/[\\/]katex[\\/].*\.css$/.test(id.split("?")[0])) return null;
      const out = code.replace(/src:\s*([^;}]+)/g, (whole: string, list: string) => {
        const woff2 = list
          .split(/,(?![^(]*\))/)
          .map((s) => s.trim())
          .filter((s) => /\.woff2/.test(s));
        return woff2.length ? `src:${woff2.join(",")}` : whole;
      });
      return { code: out, map: null };
    },
  };
}

/** Dev only: serve tests/fixtures/ at /fixtures/. */
function fixtures(): Plugin {
  return {
    name: "stagekit:fixtures",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/fixtures/", (req, res, next) => {
        const file = resolve(FIXTURES, decodeURIComponent((req.url ?? "").replace(/^\//, "").split("?")[0]));
        if (!file.startsWith(FIXTURES) || !existsSync(file)) return next();
        res.setHeader("Content-Type", file.endsWith(".json") ? "application/json" : "application/octet-stream");
        res.end(readFileSync(file));
      });
    },
  };
}

export default defineConfig(({ command }) => ({
  plugins: [vue(), katexWoff2Only(), fixtures()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  define:
    command === "build"
      ? {
          "process.env.NODE_ENV": JSON.stringify("production"),
          __VUE_OPTIONS_API__: "true",
          __VUE_PROD_DEVTOOLS__: "false",
          __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
        }
      : {},
  build: {
    outDir: "dist",
    emptyOutDir: true,
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    cssCodeSplit: false,
    sourcemap: false,
    minify: true,
    target: "es2022",
    lib: {
      entry: fileURLToPath(new URL("./src/main.ts", import.meta.url)),
      name: "stagekit",
      formats: ["iife"],
      fileName: () => "index.js",
      cssFileName: "index",
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
  },
}));
