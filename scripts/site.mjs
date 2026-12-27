#!/usr/bin/env node
/** Preview the homepage, or with --build copy it to site/dist for any static host. */
import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const own = ["index.html", "site.css", "site.js", "dashboard.png"];
// Kept in one place, with the dashboard.
const shared = [
  "key.js", "icon.svg",
  "fonts/instrument-sans.woff2", "fonts/instrument-sans.LICENSE.txt",
  "fonts/jetbrains-mono.woff2", "fonts/jetbrains-mono.LICENSE.txt",
];
const files = new Map([
  ...own.map((name) => [name, join(root, "site", name)]),
  ...shared.map((name) => [name, join(root, "packages/cli/ui", name)]),
]);

if (process.argv.includes("--build")) {
  const out = join(root, "site/dist");
  rmSync(out, { recursive: true, force: true });
  for (const [name, path] of files) {
    mkdirSync(dirname(join(out, name)), { recursive: true });
    copyFileSync(path, join(out, name));
  }
  console.log("website built in site/dist");
} else {
  const types = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
  const port = Number(process.env.PORT ?? 4750);
  createServer((req, res) => {
    const name = new URL(req.url, "http://localhost").pathname.slice(1) || "index.html";
    const path = files.get(name);
    if (!path) return res.writeHead(404).end("not found");
    res.writeHead(200, { "content-type": types[extname(name)] ?? "text/plain", "cache-control": "no-cache" });
    res.end(readFileSync(path));
  }).listen(port, "127.0.0.1", () => console.log(`Kleidi homepage: http://127.0.0.1:${port}`));
}
