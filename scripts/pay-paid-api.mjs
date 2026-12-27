#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Kleidi } from "../packages/sdk/src/index.ts";
import { fetchPaid } from "../packages/sdk/src/x402.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const state = JSON.parse(readFileSync(join(root, ".secrets", "wallet.json"), "utf8"));
const wallet = await Kleidi.create({
  vaultAddress: state.vaultAddress,
  token: state.token,
  signerUrl: "http://127.0.0.1:8787",
  signerToken: readFileSync(join(root, ".secrets", "signer.token"), "utf8").trim(),
  feePayerSecret: readFileSync(join(root, ".secrets", "fee-payer.secret"), "utf8").trim(),
});
const res = await fetchPaid(wallet, "http://127.0.0.1:8790/data", `paid-api-${Date.now()}`, {
  recipient: state.recipient,
  amount: 1000000n,
  network: "stellar:testnet",
});
console.log("status", res.status);
console.log(await res.text());
if (res.status !== 200) process.exit(1);
