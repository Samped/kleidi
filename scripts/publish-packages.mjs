#!/usr/bin/env node
/**
 * Publish every package to npm, starting with the ones the others need. Versions that are
 * already on npm are skipped, so it is safe to run again. Add --dry-run to try it first.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dryRun = process.argv.includes("--dry-run");

for (const folder of ["shared", "encoding", "signer", "passport", "pool", "seller", "sdk", "mcp", "cli"]) {
  const cwd = join(root, "packages", folder);
  const { name, version } = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
  const res = await fetch(`https://registry.npmjs.org/${name.replace("/", "%2f")}`, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok && res.status !== 404) throw new Error(`npm answered ${res.status} for ${name}. Try again in a minute`);
  if (res.ok && (await res.json()).versions?.[version]) {
    console.log(`${name}@${version} is already on npm`);
    continue;
  }
  console.log(`\npublishing ${name}@${version}`);
  try {
    execFileSync("npm", ["publish", "--ignore-scripts", ...(dryRun ? ["--dry-run"] : [])], { cwd, stdio: "inherit" });
  } catch {
    console.error(`\n${name} was not published. Fix the problem above and run this again. It continues from here.`);
    process.exit(1);
  }
}
console.log(dryRun ? "\ndry run finished. Nothing was published" : "\nevery package is on npm");
