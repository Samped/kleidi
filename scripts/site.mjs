#!/usr/bin/env node
/** Preview the homepage and docs, or with --build copy it to site/dist for any static host. */
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDocs } from "./docs-site.mjs";
import { relay } from "../api/relay.js";
import { buildEngine } from "./engine.mjs";
import { testAccounts } from "./test-accounts.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const own = ["index.html", "site.css", "site.js", "docs.css", "docs.js", "dashboard.png", "email-logo.png",
  "app/index.html", "app/web.css", "app/web.js", "app/chain.js",
  "app/account.js", "app/device.js", "app/online.js", "app/integrate.js", "app/config.js"];
// Kept in one place, with the dashboard.
const shared = [
  "icon.svg", "logo.svg", "app.css", "key.js", "shared.js", "controls.js",
  "fonts/geist.woff2", "fonts/geist.LICENSE.txt",
  "fonts/geist-mono.woff2", "fonts/geist-mono.LICENSE.txt",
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
  writeFileSync(join(out, "app/engine.js"), await buildEngine());
  mkdirSync(join(out, "docs"));
  for (const [name, text] of buildDocs()) writeFileSync(join(out, "docs", name), text);
  console.log("website built in site/dist");
} else {
  const types = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json" };
  const port = Number(process.env.PORT ?? 4750);
  const testing = process.argv.includes("--test-login");
  const accounts = testAccounts();
  // With the test login, sellers on this computer can be paid too.
  const fetchFor = relay(testing ? { check: accounts.check, allowLocal: true } : {});
  const engine = await buildEngine();
  createServer((req, res) => {
    if (req.url.startsWith("/test-accounts/")) return accounts(req, res, "/test-accounts").catch(() => res.writeHead(400).end("{}"));
    const name = new URL(req.url, "http://localhost").pathname.slice(1).replace(/^$|(?<=^(docs|app)\/)$/, "index.html");
    if (name === "docs" || name === "app") return res.writeHead(302, { location: `/${name}/` }).end();
    if (name === "api/relay/") return void fetchFor(req, res);
    if (name === "app/engine.js") return res.writeHead(200, { "content-type": types[".js"], "cache-control": "no-cache" }).end(engine);
    if (name.startsWith("docs/")) {
      try {
        // Built again each time, so an edited guide shows after a reload.
        const text = buildDocs().get(name.slice(5));
        if (!text) return res.writeHead(404).end("not found");
        return res.writeHead(200, { "content-type": types[extname(name)], "cache-control": "no-cache" }).end(text);
      } catch (err) {
        return res.writeHead(500, { "content-type": "text/plain" }).end(err.message);
      }
    }
    if (name === "app/config.js" && testing) {
      return res.writeHead(200, { "content-type": types[".js"], "cache-control": "no-cache" }).end('export const SUPABASE_URL = "";\nexport const SUPABASE_KEY = "";\n');
    }
    const path = files.get(name);
    if (!path) return res.writeHead(404).end("not found");
    res.writeHead(200, { "content-type": types[extname(name)] ?? "text/plain", "cache-control": "no-cache" });
    res.end(readFileSync(path));
  }).listen(port, "127.0.0.1", () => console.log(`Kleidi homepage: http://127.0.0.1:${port}`));
}
