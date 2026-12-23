#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Kleidi } from "../packages/sdk/src/index.ts";
import { addLane, jsonSafe } from "./demo-ops.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const state = JSON.parse(readFileSync(join(root, ".secrets", "wallet.json"), "utf8"));
const wallet = await Kleidi.create({
  vaultAddress: state.vaultAddress,
  token: state.token,
  signerUrl: "http://127.0.0.1:8787",
  signerToken: readFileSync(join(root, ".secrets", "signer.token"), "utf8").trim(),
  feePayerSecret: readFileSync(join(root, ".secrets", "fee-payer.secret"), "utf8").trim(),
  recipients: state.recipients ?? [state.recipient],
});

let lane;
try {
  lane = jsonSafe(await wallet.lane(1));
} catch {
  lane = await addLane(1, 200000000n);
}

const pay0 = await wallet.pay({
  to: state.recipient,
  amount: 1000000n,
  requestId: `lane0-${Date.now()}`,
  laneId: 0,
});
const pay1 = await wallet.pay({
  to: state.recipient,
  amount: 1000000n,
  requestId: `lane1-${Date.now()}`,
  laneId: 1,
});
const status = jsonSafe(await wallet.status());
const lane1 = jsonSafe(await wallet.lane(1));
console.log(JSON.stringify({ lane, pay0, pay1, status, lane1 }, null, 2));
