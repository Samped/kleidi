#!/usr/bin/env node
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Kleidi } from "../../sdk/src/index.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");

function loadJson(path: string) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function config() {
  const statePath = join(root, ".secrets", "wallet.json");
  if (!existsSync(statePath)) {
    throw new Error("missing .secrets/wallet.json; run scripts/deploy-vault.mjs first");
  }
  const state = loadJson(statePath);
  const feePayerSecret = readFileSync(join(root, ".secrets", "fee-payer.secret"), "utf8").trim();
  const signerToken = readFileSync(join(root, ".secrets", "signer.token"), "utf8").trim();
  return {
    vaultAddress: state.vaultAddress,
    token: state.token,
    signerUrl: state.signerUrl ?? "http://127.0.0.1:8787",
    signerToken,
    feePayerSecret,
    recipients: state.recipients ?? [state.recipient],
    passportAgentId: state.passportAgentId ?? "demo-approved",
    poolAddress: state.poolAddress,
    passportAddress: state.passportAddress,
  };
}

function print(value: unknown) {
  console.log(JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const wallet = await Kleidi.create(config());
  if (cmd === "status") return print(await wallet.status());
  if (cmd === "check") {
    const [to, amount] = args;
    if (!to || !amount) throw new Error("usage: kleidi check <to> <amount>");
    return print(await wallet.check({ to, amount: BigInt(amount) }));
  }
  if (cmd === "pay") {
    const [to, amount, requestId] = args;
    if (!to || !amount) throw new Error("usage: kleidi pay <to> <amount> [requestId]");
    return print(await wallet.pay({ to, amount: BigInt(amount), requestId: requestId ?? `cli-${Date.now()}` }));
  }
  if (cmd === "receipt") {
    if (!args[0]) throw new Error("usage: kleidi receipt <requestId>");
    return print(await wallet.receipt(args[0]));
  }
  if (cmd === "recover-pending") return print(await wallet.recoverPending());
  if (cmd === "prove") {
    const [policy, provider, requestId] = args;
    if (!policy || !provider || !requestId) {
      throw new Error("usage: kleidi prove <policy> <provider> <requestId>");
    }
    return print(await wallet.prove(policy, { provider, requestId }));
  }
  if (cmd === "add-lane") {
    const { addLane } = await import("../../../scripts/demo-ops.mjs");
    return print(await addLane(Number(args[0] ?? 1)));
  }
  if (cmd === "recover") {
    const { guardianRecover } = await import("../../../scripts/demo-ops.mjs");
    return print(await guardianRecover());
  }
  if (cmd === "freeze-conflict") {
    const { conflictFreeze } = await import("../../../scripts/demo-ops.mjs");
    return print(await conflictFreeze());
  }
  if (cmd === "freeze") {
    const { ownerFreeze } = await import("../../../scripts/demo-ops.mjs");
    return print(await ownerFreeze());
  }
  if (cmd === "unfreeze") {
    const { ownerUnfreeze } = await import("../../../scripts/demo-ops.mjs");
    return print(await ownerUnfreeze());
  }
  if (cmd === "cancel-recovery") {
    const { cancelRecovery } = await import("../../../scripts/demo-ops.mjs");
    return print(await cancelRecovery());
  }
  if (cmd === "set-policy") {
    const [maxPayment, dailyLimit, ...recipients] = args;
    if (!maxPayment || !dailyLimit || !recipients.length) {
      throw new Error("usage: kleidi set-policy <maxPayment> <dailyLimit> <recipient...>");
    }
    const { setPolicy } = await import("../../../scripts/demo-ops.mjs");
    return print(
      await setPolicy({ maxPayment: BigInt(maxPayment), dailyLimit: BigInt(dailyLimit), recipients }),
    );
  }
  console.log(`kleidi status
kleidi check <to> <amount>
kleidi pay <to> <amount> [requestId]
kleidi receipt <requestId>
kleidi recover-pending
kleidi prove <policy> <provider> <requestId>
kleidi add-lane [laneId]
kleidi freeze-conflict
kleidi recover
kleidi cancel-recovery
kleidi freeze
kleidi unfreeze
kleidi set-policy <maxPayment> <dailyLimit> <recipient...>
  (replaces the whole recipient list; include the pool address to keep deposits)

Owner and guardian actions are separate from agent tools.
Policy, recovery, and key export are not available through the agent interface.`);
}

// snarkjs keeps worker threads open after a proof, so exit explicitly.
main().then(() => process.exit(0), (err) => {
  console.error(err.code ? `${err.code}: ${err.message}` : err.message ?? err);
  process.exit(1);
});
