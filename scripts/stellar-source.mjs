/**
 * Load a Stellar identity from a secret file without putting the seed on argv.
 * Never prints seeds.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "@kleidi/shared";

export function stellarConfigDir(root) {
  const dir = join(dataDir(root), "stellar-cli");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function ensureIdentity(root, name, secretPath) {
  const configDir = stellarConfigDir(root);
  const secret = readFileSync(secretPath, "utf8").trim();
  execFileSync(
    "stellar",
    ["keys", "add", name, "--secret-key", "--overwrite", "--config-dir", configDir],
    {
      encoding: "utf8",
      cwd: root,
      input: `${secret}\n`,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, PATH: `${process.env.HOME}/.local/bin:${process.env.PATH}` },
    },
  );
  return name;
}

export function stellarArgs(root, args) {
  return ["--config-dir", stellarConfigDir(root), ...args];
}
