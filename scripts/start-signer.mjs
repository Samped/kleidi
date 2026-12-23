#!/usr/bin/env node
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Networks } from "@stellar/stellar-sdk";
import { ensureToken, startSigner } from "../packages/signer/src/index.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const secrets = join(root, ".secrets");
mkdirSync(secrets, { recursive: true, mode: 0o700 });
const walletPath = join(secrets, "wallet.json");
if (!existsSync(walletPath)) {
  console.error("missing .secrets/wallet.json");
  process.exit(1);
}
const wallet = JSON.parse(readFileSync(walletPath, "utf8"));
const token = ensureToken(join(secrets, "signer.token"));
startSigner({
  dataDir: join(secrets, "signer"),
  token,
  networkPassphrase: Networks.TESTNET,
  vaultAddress: wallet.vaultAddress,
  host: process.env.KLEIDI_SIGNER_HOST ?? "127.0.0.1",
  port: Number(process.env.KLEIDI_SIGNER_PORT ?? 8787),
});
console.error("kleidi signer listening on 127.0.0.1:8787");
