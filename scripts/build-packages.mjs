#!/usr/bin/env node
/** Compile every package to packages/<name>/dist, in dependency order. */
import { execFileSync } from "node:child_process";
import { copyFileSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
for (const name of ["shared", "encoding", "signer", "passport", "pool", "sdk", "mcp", "cli"]) {
  const dir = join(root, "packages", name);
  rmSync(join(dir, "dist"), { recursive: true, force: true });
  execFileSync(process.execPath, [tsc, "-p", dir], { stdio: "inherit" });
  for (const file of readdirSync(join(dir, "src"))) {
    if (/\.m(js|ts)$/.test(file)) copyFileSync(join(dir, "src", file), join(dir, "dist", file));
  }
}
console.log("packages built");
