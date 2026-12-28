/** What the command line and the dashboard know about the wallet and the install on this computer. */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Asset } from "@stellar/stellar-sdk";
import { dataDir, projectRoot, readJson, resolveNetwork, tokenAddress } from "@kleidi/shared";
import type { Coin } from "./amount.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

export const secretsPath = () => dataDir(projectRoot());

/** The saved wallet, or an error that says how to get one. */
export function readWallet() {
  const path = join(secretsPath(), "wallet.json");
  if (!existsSync(path)) throw new Error(`no wallet found at ${path}; run \`kleidi init\` or \`kleidi connect <file>\` first`);
  return JSON.parse(readFileSync(path, "utf8"));
}

export function tokenSymbol({ token, network }: { token: string; network?: string }): Coin {
  const net = resolveNetwork({ network });
  if (token === Asset.native().contractId(net.passphrase)) return "XLM";
  try {
    return token === tokenAddress("usdc", net.name) ? "USDC" : null;
  } catch {
    return null;
  }
}

function shellQuote(value: string) {
  return /^[\w./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}

/** A wallet whose setup stopped halfway is not ready. Creating it again carries on. */
export function walletReady() {
  const path = join(secretsPath(), "wallet.json");
  return existsSync(path) && !readJson<{ setup?: unknown }>(path, {}).setup;
}

/** How to run Kleidi from here, so that commands and settings work as they are. */
export function setup() {
  const installed = HERE.split(/[\\/]/).includes("node_modules");
  const root = join(HERE, "..", "..", "..");
  // A copied command must act on this wallet, whatever folder it is run from.
  const env: Record<string, string> = process.env.KLEIDI_DATA_DIR
    ? { KLEIDI_DATA_DIR: resolve(process.env.KLEIDI_DATA_DIR) }
    : { KLEIDI_HOME: resolve(projectRoot()) };
  const prefix = Object.entries(env).map(([name, value]) => `${name}=${shellQuote(value)}`).join(" ");
  const custom = process.env.KLEIDI_DATA_DIR || process.env.KLEIDI_HOME;
  return {
    installed,
    root: installed ? null : root,
    env: prefix,
    hasWallet: walletReady(),
    folder: resolve(secretsPath()),
    cli: `${custom ? `${prefix} ` : ""}${installed ? "npx kleidi" : "npm run cli --"}`,
    mcp: {
      command: installed ? "npx" : "npm",
      args: installed ? ["--no", "kleidi-mcp"] : ["--prefix", root, "run", "--silent", "mcp"],
      env,
    },
  };
}
