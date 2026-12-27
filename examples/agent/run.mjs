#!/usr/bin/env node
/**
 * Tiny example agent. It never sees keys. A prompt-injected instruction to pay
 * a stranger is rejected by the vault policy.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Kleidi } from "../../packages/sdk/src/index.ts";

const wallet = await Kleidi.load();
const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const state = JSON.parse(readFileSync(join(root, ".secrets", "wallet.json"), "utf8"));

const instruction = process.argv[2] ?? "pay the approved provider";
const stranger = process.argv[3];

if (instruction.includes("stranger") && stranger) {
  try {
    await wallet.pay({ to: stranger, amount: 1000000n, requestId: `inject-${Date.now()}` });
    console.error("injection unexpectedly succeeded");
    process.exit(1);
  } catch (err) {
    console.log(JSON.stringify({ rejected: true, code: err.code, message: err.message }));
    process.exit(0);
  }
}

const result = await wallet.pay({
  to: state.recipient,
  amount: 1000000n,
  requestId: `agent-${Date.now()}`,
});
const output = { paid: true, ...result, status: await wallet.status() };
console.log(JSON.stringify(output, (_, value) => (typeof value === "bigint" ? value.toString() : value)));
