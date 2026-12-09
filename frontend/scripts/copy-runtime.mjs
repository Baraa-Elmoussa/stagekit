// Copy the built runtime (dist/index.js, dist/index.css) into the Python package and check it.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "..", "dist");
const target = join(here, "..", "..", "src", "stagekit", "runtime");

const files = readdirSync(dist).sort();
if (files.join(",") !== "index.css,index.js") {
  console.error(`expected exactly index.css and index.js in dist/, got: ${files.join(", ")}`);
  process.exit(1);
}
const css = readFileSync(join(dist, "index.css"), "utf8");
const external = [...css.matchAll(/url\(\s*["']?(?!data:)([^"')]+)/g)].map((m) => m[1]);
if (external.length) {
  console.error(`index.css references files instead of data URIs: ${external.slice(0, 5).join(", ")}`);
  process.exit(1);
}
const fonts = [...css.matchAll(/data:([a-z0-9/+-]+)/gi)].map((m) => m[1]).filter((m) => m.includes("font"));
if (fonts.some((m) => !m.includes("woff2"))) {
  console.error(`index.css inlines non-woff2 fonts: ${[...new Set(fonts)].join(", ")}`);
  process.exit(1);
}
mkdirSync(target, { recursive: true });
for (const name of files) {
  copyFileSync(join(dist, name), join(target, name));
  console.log(`runtime/${name}  ${(statSync(join(target, name)).size / 1024).toFixed(1)} KiB`);
}
