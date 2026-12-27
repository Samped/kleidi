#!/usr/bin/env node
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { Networks } from "@stellar/stellar-sdk";
import { dataDir, projectRoot } from "@kleidi/shared";
import { ensureToken, startSigner } from "./index.ts";

const secrets = dataDir(projectRoot());
mkdirSync(secrets, { recursive: true, mode: 0o700 });
const walletPath = join(secrets, "wallet.json");
if (!existsSync(walletPath)) {
  console.error(`missing ${walletPath}`);
  process.exit(1);
}
const wallet = JSON.parse(readFileSync(walletPath, "utf8"));
const token = ensureToken(join(secrets, "signer.token"));
const port = Number(process.env.KLEIDI_SIGNER_PORT ?? 8787);
startSigner({
  dataDir: join(secrets, "signer"),
  token,
  networkPassphrase: Networks.TESTNET,
  vaultAddress: wallet.vaultAddress,
  host: process.env.KLEIDI_SIGNER_HOST ?? "127.0.0.1",
  port,
});
console.error(`kleidi signer listening on port ${port}`);
