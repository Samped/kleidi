#!/usr/bin/env node
/**
 * Crash-recovery check: kill the signer after a payment is saved as pending,
 * restart it, recover, and confirm the requestId is not paid twice.
 */
import { spawn, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Kleidi } from "../packages/sdk/src/index.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const token = readFileSync(join(root, ".secrets", "signer.token"), "utf8").trim();
const state = JSON.parse(readFileSync(join(root, ".secrets", "wallet.json"), "utf8"));

function startSigner() {
  const child = spawn("npx", ["tsx", "scripts/start-signer.mjs"], {
    cwd: root,
    stdio: "ignore",
    detached: true,
  });
  child.unref();
  return child;
}

async function waitHealth() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch("http://127.0.0.1:8787/health", {
        headers: { authorization: `Bearer ${token}` },
      });
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("signer did not come back");
}

async function pending() {
  const res = await fetch("http://127.0.0.1:8787/pending", {
    headers: { authorization: `Bearer ${token}` },
  });
  return res.json();
}

function killSigner() {
  const text = execFileSync("bash", ["-lc", "lsof -t -iTCP:8787 -sTCP:LISTEN || true"], {
    encoding: "utf8",
  });
  for (const pid of text.split("\n").map((s) => Number(s.trim())).filter(Boolean)) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // already gone
    }
  }
}

const wallet = await Kleidi.create({
  vaultAddress: state.vaultAddress,
  token: state.token,
  signerUrl: "http://127.0.0.1:8787",
  signerToken: token,
  feePayerSecret: readFileSync(join(root, ".secrets", "fee-payer.secret"), "utf8").trim(),
  recipients: state.recipients ?? [state.recipient],
});

const requestId = `crash-${Date.now()}`;
const payPromise = wallet
  .pay({
    to: state.recipient,
    amount: 1000000n,
    requestId,
  })
  .then(
    (value) => ({ ok: true, value }),
    (error) => ({ ok: false, error }),
  );

let sawPending = false;
for (let i = 0; i < 150; i++) {
  try {
    const body = await pending();
    if (body.pending?.requestId === requestId) {
      sawPending = true;
      break;
    }
  } catch {
    // signer may already be dying
  }
  await new Promise((r) => setTimeout(r, 200));
}
if (!sawPending) {
  const result = await payPromise;
  throw new Error(`did not observe pending payment before crash: ${JSON.stringify(result)}`);
}

killSigner();
await new Promise((r) => setTimeout(r, 500));
await payPromise;

startSigner();
await waitHealth();
const recovered = await wallet.recoverPending();
const receipt = await wallet.receipt(requestId);
if (receipt?.status !== "confirmed") {
  throw new Error(`expected confirmed receipt, got ${JSON.stringify({ receipt, recovered })}`);
}
if (!receipt.requestHash || !receipt.quotedPrice) {
  throw new Error("receipt is missing requestHash or quotedPrice");
}

let doublePayBlocked = false;
try {
  await wallet.pay({ to: state.recipient, amount: 1000000n, requestId });
} catch (err) {
  doublePayBlocked = err.code === "PENDING" || String(err.message).includes("already paid");
}
if (!doublePayBlocked) throw new Error("requestId paid twice");
console.log(JSON.stringify({ crashed: true, recovered, requestId, receipt, doublePayBlocked }, null, 2));
