#!/usr/bin/env node
/** Compile every package to packages/<name>/dist, in dependency order. */
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
for (const name of ["shared", "encoding", "signer", "passport", "pool", "seller", "sdk", "mcp", "cli"]) {
  const dir = join(root, "packages", name);
  rmSync(join(dir, "dist"), { recursive: true, force: true });
  execFileSync(process.execPath, [tsc, "-p", dir], { stdio: "inherit" });
  for (const file of readdirSync(join(dir, "src"))) {
    if (!/\.m(js|ts)$/.test(file)) continue;
    // tsc does not emit these, so point their local imports at the compiled files.
    const text = readFileSync(join(dir, "src", file), "utf8");
    writeFileSync(join(dir, "dist", file), text.replace(/(from "\.\/[^"]+)\.ts"/g, '$1.js"'));
  }
}
console.log("packages built");
