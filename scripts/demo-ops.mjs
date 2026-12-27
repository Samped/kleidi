#!/usr/bin/env node
/**
 * Owner/guardian/demo operations. Never prints seeds.
 * Agent tools do not call this module.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync, copyFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Address,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  authorizeEntry,
  inspectAuthEntry,
  nativeToScVal,
  rpc,
} from "@stellar/stellar-sdk";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { Kleidi } from "../packages/sdk/src/index.ts";
import { KleidiSigner } from "../packages/signer/src/index.ts";
import { atomicWrite } from "../packages/shared/src/index.ts";
import { ensureIdentity, stellarArgs } from "./stellar-source.mjs";
import {
  intentHash,
  keyHash,
  networkIdFromPassphrase,
  ownerMessage,
  paymentMessage,
  policyExtra,
  recoveryExtra,
  signatureScVal,
} from "../packages/encoding/src/index.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const secrets = join(root, ".secrets");

export function loadState() {
  return JSON.parse(readFileSync(join(secrets, "wallet.json"), "utf8"));
}

export function jsonSafe(value) {
  return JSON.parse(
    JSON.stringify(value, (_, v) => {
      if (typeof v === "bigint") return v.toString();
      if (v instanceof Uint8Array) return Buffer.from(v).toString("hex");
      if (v && typeof v === "object" && v.type === "Buffer" && Array.isArray(v.data)) {
        return Buffer.from(v.data).toString("hex");
      }
      if (v && typeof v === "object" && v[0] !== undefined && v[31] !== undefined && Object.keys(v).length === 32) {
        return Buffer.from(Object.values(v)).toString("hex");
      }
      return v;
    }),
  );
}

function feeSecret() {
  return readFileSync(join(secrets, "fee-payer.secret"), "utf8").trim();
}

function signerToken() {
  return readFileSync(join(secrets, "signer.token"), "utf8").trim();
}

export async function client() {
  const state = loadState();
  return Kleidi.create({
    vaultAddress: state.vaultAddress,
    token: state.token,
    signerUrl: state.signerUrl ?? "http://127.0.0.1:8787",
    signerToken: signerToken(),
    feePayerSecret: feeSecret(),
    recipients: state.recipients ?? [state.recipient],
    passportAgentId: "demo-approved",
    poolAddress: state.poolAddress,
    passportAddress: state.passportAddress,
  });
}

function liveSigner() {
  const state = loadState();
  return new KleidiSigner({
    dataDir: join(secrets, "signer"),
    token: signerToken(),
    networkPassphrase: Networks.TESTNET,
    vaultAddress: state.vaultAddress,
  });
}

function invoke(fnArgs, { send = true, cost = false } = {}) {
  const state = loadState();
  const args = [
    "contract",
    "invoke",
    "--id",
    state.vaultAddress,
    "--source-account",
    "kleidi-fee-payer",
    "--network",
    "testnet",
  ];
  if (!send) args.push("--send=no");
  if (cost) args.push("--cost");
  args.push("--", ...fnArgs);
  ensureIdentity(root, "kleidi-fee-payer", join(secrets, "fee-payer.secret"));
  return execFileSync("stellar", stellarArgs(root, args), {
    encoding: "utf8",
    cwd: root,
    env: { ...process.env, PATH: `/home/samuel/.local/bin:${process.env.PATH}` },
  });
}

function writeJson(dir, name, value) {
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(value));
  return path;
}

function loadGuardian(name) {
  return ml_dsa65.keygen(Buffer.from(readFileSync(join(secrets, name), "utf8").trim(), "hex"));
}

function loadOwner() {
  return ml_dsa65.keygen(Buffer.from(readFileSync(join(secrets, "owner.seed"), "utf8").trim(), "hex"));
}

function signPaymentLocal({ keys, nextKeys, laneId, step, payload, to, amount }) {
  const state = loadState();
  const intent = intentHash({
    token: state.token,
    from: state.vaultAddress,
    to,
    amount,
  });
  const nextHash = keyHash(nextKeys.publicKey);
  const message = paymentMessage({
    networkId: networkIdFromPassphrase(Networks.TESTNET),
    vaultAddress: state.vaultAddress,
    laneId,
    step,
    signaturePayload: payload,
    nextKeyHash: nextHash,
    intentHash: intent,
  });
  const sig = ml_dsa65.sign(message, keys.secretKey, { context: new Uint8Array() });
  return {
    publicKey: keys.publicKey,
    nextKeyHash: nextHash,
    intentHash: intent,
    sig,
    signaturePayload: payload,
    laneId,
  };
}

async function feeAccount(server, feePayer) {
  let last;
  for (let i = 0; i < 5; i++) {
    try {
      return await server.getAccount(feePayer.publicKey());
    } catch (err) {
      last = err;
      await new Promise((r) => setTimeout(r, 500 * (i + 1)));
    }
  }
  throw last;
}

export async function attemptPayWithStepKey({ step, laneId = 0, to, amount }) {
  const state = loadState();
  const signer = liveSigner();
  const keys = signer.derive(laneId, step);
  const nextKeys = signer.derive(laneId, step + 1);
  const server = new rpc.Server("https://soroban-testnet.stellar.org");
  const feePayer = Keypair.fromSecret(feeSecret());
  const passphrase = Networks.TESTNET;
  const call = {
    contract: state.token,
    function: "transfer",
    args: [
      Address.fromString(state.vaultAddress).toScVal(),
      Address.fromString(to).toScVal(),
      nativeToScVal(amount, { type: "i128" }),
    ],
  };
  const build = async (auth) =>
    new TransactionBuilder(await feeAccount(server, feePayer), {
      fee: BASE_FEE,
      networkPassphrase: passphrase,
    })
      .addOperation(Operation.invokeContractFunction(auth ? { ...call, auth } : call))
      .setTimeout(120)
      .build();

  const recorded = await server.simulateTransaction(await build());
  if (!rpc.Api.isSimulationSuccess(recorded)) {
    throw new Error(String(recorded.error));
  }
  const { sequence } = await server.getLatestLedger();
  const auth = await Promise.all(
    recorded.result.auth.map(async (entry) => {
      if (inspectAuthEntry(entry).address !== state.vaultAddress) return entry;
      return authorizeEntry(
        entry,
        async (_preimage, payload) => {
          const signed = signPaymentLocal({
            keys,
            nextKeys,
            laneId,
            step,
            payload: Buffer.from(payload),
            to,
            amount,
          });
          return {
            signatureScVal: signatureScVal({
              publicKey: signed.publicKey,
              nextKeyHash: signed.nextKeyHash,
              intentHash: signed.intentHash,
              laneId,
              sig: signed.sig,
              signaturePayload: signed.signaturePayload,
            }),
          };
        },
        sequence + 100,
        passphrase,
      );
    }),
  );
  const signedTx = await build(auth);
  const enforced = await server.simulateTransaction(signedTx, undefined, "enforce");
  if (!rpc.Api.isSimulationSuccess(enforced)) {
    return { rejected: true, error: String(enforced.error) };
  }
  const tx = rpc.assembleTransaction(signedTx, enforced).build();
  tx.sign(feePayer);
  const sent = await server.sendTransaction(tx);
  if (sent.status !== "PENDING") {
    return { rejected: true, error: `send ${sent.status}` };
  }
  const polled = await server.pollTransaction(sent.hash);
  if (polled.status !== "SUCCESS") {
    return { rejected: true, error: JSON.stringify(polled), hash: sent.hash };
  }
  return { rejected: false, hash: sent.hash };
}

export async function stealOldKey() {
  const wallet = await client();
  const state = loadState();
  const status = jsonSafe(await wallet.status());
  const step = Number(status.lane0_step);
  if (step < 1) {
    throw new Error("need at least one successful payment before stealing an old key");
  }
  const before = status;
  const attempt = await attemptPayWithStepKey({
    step: step - 1,
    to: state.recipient,
    amount: 1000000n,
  });
  const after = jsonSafe(await wallet.status());
  return {
    note: "Tried to pay with the previous step key.",
    oldStep: step - 1,
    currentStep: step,
    rejected: attempt.rejected === true,
    error: attempt.error ?? null,
    stateUnchanged: before.lane0_step === after.lane0_step && before.balance === after.balance,
    status: after,
  };
}

export async function conflictFreeze() {
  const wallet = await client();
  const state = loadState();
  const status = jsonSafe(await wallet.status());
  const step = Number(status.lane0_step);
  const signer = liveSigner();
  const keys = signer.derive(0, step);
  const nextA = signer.derive(0, step + 1);
  const nextB = signer.derive(0, step + 2);
  const payloadA = randomBytes(32);
  const payloadB = randomBytes(32);
  const a = signPaymentLocal({
    keys,
    nextKeys: nextA,
    laneId: 0,
    step,
    payload: payloadA,
    to: state.recipient,
    amount: 1000000n,
  });
  const b = signPaymentLocal({
    keys,
    nextKeys: nextB,
    laneId: 0,
    step,
    payload: payloadB,
    to: state.recipient,
    amount: 2000000n,
  });
  const dir = mkdtempSync(join(tmpdir(), "kleidi-report-"));
  const aPath = writeJson(dir, "a.json", {
    intent_hash: Buffer.from(a.intentHash).toString("hex"),
    lane_id: 0,
    next_key_hash: Buffer.from(a.nextKeyHash).toString("hex"),
    public_key: Buffer.from(a.publicKey).toString("hex"),
    sig: Buffer.from(a.sig).toString("hex"),
    signature_payload: Buffer.from(a.signaturePayload).toString("hex"),
  });
  const bPath = writeJson(dir, "b.json", {
    intent_hash: Buffer.from(b.intentHash).toString("hex"),
    lane_id: 0,
    next_key_hash: Buffer.from(b.nextKeyHash).toString("hex"),
    public_key: Buffer.from(b.publicKey).toString("hex"),
    sig: Buffer.from(b.sig).toString("hex"),
    signature_payload: Buffer.from(b.signaturePayload).toString("hex"),
  });
  const raw = invoke(
    ["report", "--lane_id", "0", "--step", String(step), "--a-file-path", aPath, "--b-file-path", bPath],
    { cost: true },
  );
  const after = jsonSafe(await wallet.status());
  return {
    note: "Submitted two conflicting current-key signatures.",
    report: raw.trim(),
    frozen: after.frozen === true,
    status: after,
  };
}

async function existingLanes(wallet) {
  const lanes = [];
  for (let laneId = 0; laneId < 8; laneId++) {
    try {
      lanes.push({ laneId, step: Number((await wallet.lane(laneId)).step) });
    } catch (err) {
      if (err.code !== "BAD_LANE") throw err;
    }
  }
  return lanes;
}

export async function guardianRecover() {
  const wallet = await client();
  const state = loadState();
  const status = jsonSafe(await wallet.status());
  const lanes = await existingLanes(wallet);
  // Every recovery gets a new master seed. Reusing one would not recover from a stolen seed.
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const recoveryDir = join(secrets, `signer-recovery-${stamp}`);
  const recovery = new KleidiSigner({
    dataDir: recoveryDir,
    token: "unused",
    networkPassphrase: Networks.TESTNET,
    vaultAddress: state.vaultAddress,
  });
  const newHashes = lanes.map(({ laneId, step }) => keyHash(recovery.derive(laneId, step + 1).publicKey));
  const message = ownerMessage({
    domain: "kleidi-recover",
    networkId: networkIdFromPassphrase(Networks.TESTNET),
    vaultAddress: state.vaultAddress,
    nonce: Number(status.recovery_nonce),
    extra: recoveryExtra(newHashes),
  });
  const g1 = loadGuardian("guardian1.seed");
  const g2 = loadGuardian("guardian2.seed");
  const sigs = [g1, g2].map((g) => ({
    public_key: Buffer.from(g.publicKey).toString("hex"),
    sig: Buffer.from(ml_dsa65.sign(message, g.secretKey, { context: new Uint8Array() })).toString("hex"),
  }));
  const dir = mkdtempSync(join(tmpdir(), "kleidi-recover-"));
  const sigsPath = writeJson(dir, "sigs.json", sigs);
  const proposed = invoke([
    "propose_lanes",
    "--new_key_hashes",
    JSON.stringify(newHashes.map((hash) => hash.toString("hex"))),
    "--sigs-file-path",
    sigsPath,
  ]);
  await new Promise((r) => setTimeout(r, 16000));
  const executed = invoke(["execute"]);
  const liveSeed = join(secrets, "signer", "master.seed");
  if (existsSync(liveSeed)) {
    copyFileSync(liveSeed, join(secrets, "signer", `master.seed.prev-${stamp}`));
  }
  copyFileSync(join(recoveryDir, "master.seed"), liveSeed);
  const after = jsonSafe(await wallet.status());
  return {
    note: "Two guardians proposed new lane keys, waited out the delay, and executed recovery.",
    proposed: proposed.trim(),
    executed: executed.trim(),
    lanes: lanes.map(({ laneId, step }) => ({ laneId, installedStep: step + 1 })),
    status: after,
  };
}

/** Sign an owner message and call the vault with it. */
async function ownerCall({ fn, domain, extra, nonceField = "owner_nonce", args = [], keyArg = "owner_public_key", sigArg = "owner_sig" }) {
  const wallet = await client();
  const state = loadState();
  const status = jsonSafe(await wallet.status());
  const owner = loadOwner();
  const message = ownerMessage({
    domain,
    networkId: networkIdFromPassphrase(Networks.TESTNET),
    vaultAddress: state.vaultAddress,
    nonce: Number(status[nonceField]),
    extra,
  });
  const sig = ml_dsa65.sign(message, owner.secretKey, { context: new Uint8Array() });
  invoke([
    fn,
    ...args,
    `--${keyArg}`,
    Buffer.from(owner.publicKey).toString("hex"),
    `--${sigArg}`,
    Buffer.from(sig).toString("hex"),
  ]);
  return jsonSafe(await wallet.status());
}

export async function ownerFreeze() {
  return ownerCall({
    fn: "freeze",
    domain: "kleidi-freeze",
    args: ["--as_guardian", "false"],
    keyArg: "public_key",
    sigArg: "sig",
  });
}

export async function ownerUnfreeze() {
  return ownerCall({ fn: "unfreeze", domain: "kleidi-unfreeze", keyArg: "public_key", sigArg: "sig" });
}

export async function cancelRecovery() {
  return ownerCall({ fn: "cancel_recovery", domain: "kleidi-cancel", nonceField: "recovery_nonce" });
}

/** Replace the whole policy. Recipients that are not listed lose access. */
export async function setPolicy({ maxPayment, dailyLimit, recipients }) {
  if (!recipients.length) throw new Error("policy needs at least one recipient");
  const status = await ownerCall({
    fn: "set_policy",
    domain: "kleidi-policy",
    extra: policyExtra({ recipients, maxPayment, dailyLimit }),
    args: [
      "--policy",
      JSON.stringify({
        recipients,
        max_payment: maxPayment.toString(),
        daily_limit: dailyLimit.toString(),
      }),
    ],
  });
  atomicWrite(join(secrets, "wallet.json"), JSON.stringify({ ...loadState(), recipients }, null, 2));
  return { status, recipients };
}

export async function addLane(laneId = 1, budget = 200000000n) {
  const wallet = await client();
  const state = loadState();
  const status = jsonSafe(await wallet.status());
  const signer = liveSigner();
  const laneKey = signer.derive(laneId, 0);
  const hash = keyHash(laneKey.publicKey);
  const extra = Buffer.concat([
    (() => {
      const b = Buffer.alloc(4);
      b.writeUInt32BE(laneId);
      return b;
    })(),
    hash,
    (() => {
      const b = Buffer.alloc(16);
      let v = BigInt(budget);
      for (let i = 15; i >= 0; i--) {
        b[i] = Number(v & 0xffn);
        v >>= 8n;
      }
      return b;
    })(),
  ]);
  const owner = loadOwner();
  const message = ownerMessage({
    domain: "kleidi-lane",
    networkId: networkIdFromPassphrase(Networks.TESTNET),
    vaultAddress: state.vaultAddress,
    nonce: Number(status.owner_nonce),
    extra,
  });
  const sig = ml_dsa65.sign(message, owner.secretKey, { context: new Uint8Array() });
  const raw = invoke([
    "add_lane",
    "--lane_id",
    String(laneId),
    "--key_hash",
    hash.toString("hex"),
    "--budget",
    budget.toString(),
    "--owner_public_key",
    Buffer.from(owner.publicKey).toString("hex"),
    "--owner_sig",
    Buffer.from(sig).toString("hex"),
  ]);
  return { added: true, laneId, result: raw.trim(), lane: jsonSafe(await wallet.lane(laneId)) };
}

export { invoke };
