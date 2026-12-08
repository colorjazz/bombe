// Inlines the demo's JS and CSS into one self-contained HTML file: dist-demo/demo-standalone.html
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = "dist-demo";
let html = readFileSync(join(dir, "demo.html"), "utf8");
html = html.replace(/<link rel="stylesheet"[^>]*href="\.\/([^"]+)"[^>]*>/g, (_, href) =>
  `<style>${readFileSync(join(dir, href), "utf8")}</style>`);
html = html.replace(/<script type="module"[^>]*src="\.\/([^"]+)"[^>]*><\/script>/g, (_, src) => {
  const js = readFileSync(join(dir, src), "utf8").replace(/<\/script/gi, "<\\/script");
  return `<script type="module">${js}</script>`;
});
if (!html.startsWith("<!doctype") && !html.startsWith("<!DOCTYPE")) throw new Error("not an HTML document");
writeFileSync(join(dir, "demo-standalone.html"), html.replace(/^<!doctype/i, "<!DOCTYPE"));
console.log(`demo-standalone.html: ${(html.length / 1024).toFixed(0)} KB`);
