#!/usr/bin/env node
/**
 * A thief has a payment key that was already used. This signs a new payment with that key and
 * offers it to the vault, which refuses it. No money moves. Make at least one payment first.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataDir, projectRoot } from "../../packages/shared/src/index.ts";
import { Kleidi, xlm } from "../../packages/sdk/src/index.ts";
import { KleidiSigner, answerSigner } from "../../packages/signer/src/index.ts";

const wallet = await Kleidi.load();
const { vaultAddress } = wallet.cfg;
const laneId = 0;
const step = Number((await wallet.lane(laneId)).step);
if (step === 0) {
  console.error("No key has been used yet. Make a payment first, then run this again.");
  process.exit(1);
}

const home = mkdtempSync(join(tmpdir(), "kleidi-thief-"));
const signer = (dir) => new KleidiSigner({ dataDir: dir, token: "", networkPassphrase: wallet.passphrase, vaultAddress });
const real = signer(join(dataDir(projectRoot()), "signer"));
const thief = signer(home);
// The thief signs with the key from the last payment in place of the next one.
thief.derive = (lane, at) => real.derive(lane, at === step ? step - 1 : at);
wallet.signer = async (path, body) => answerSigner(thief, vaultAddress, body ? "POST" : "GET", path, body ?? {}).body;

const to = (await wallet.recipients())[0];
const amount = xlm("0.1");
const order = { requestId: "theft", to, amount: String(amount), quotedPrice: String(amount), requestHash: "00".repeat(32) };
console.log(`Key ${step} already paid once. Signing a new payment with it.`);
try {
  await wallet.authorize(wallet.transferCall(to, amount), laneId, order, { source: () => wallet.feeAccount(), ledgers: 10 });
  console.error("The vault accepted a used key. This should never happen.");
  process.exitCode = 1;
} catch (err) {
  console.log(`The vault refused it. ${err.code}: ${err.message}`);
  process.exitCode = err.code === "BAD_KEY" ? 0 : 1;
} finally {
  rmSync(home, { recursive: true, force: true });
}
process.exit();
