/**
 * Owner/guardian/demo operations. Never prints seeds.
 * Agent tools do not call this module.
 */
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  Address,
  BASE_FEE,
  Keypair,
  Operation,
  TransactionBuilder,
  authorizeEntry,
  inspectAuthEntry,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { Kleidi } from "@kleidi/sdk";
import { KleidiSigner } from "@kleidi/signer";
import { atomicWrite, dataDir, projectRoot, resolveNetwork } from "@kleidi/shared";
import { address, connect, fund, send } from "./chain.ts";
import {
  intentHash,
  keyHash,
  networkIdFromPassphrase,
  ownerMessage,
  paymentMessage,
  policyExtra,
  recoveryExtra,
  signatureScVal,
} from "@kleidi/encoding";

const secrets = dataDir(projectRoot());

export function loadState() {
  return JSON.parse(readFileSync(join(secrets, "wallet.json"), "utf8"));
}

function saveState(changes) {
  atomicWrite(join(secrets, "wallet.json"), JSON.stringify({ ...loadState(), ...changes }, null, 2));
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

export function client() {
  return Kleidi.load();
}

/** Network id for signed messages. */
function passphrase() {
  return resolveNetwork(loadState()).passphrase;
}

function liveSigner() {
  const state = loadState();
  return new KleidiSigner({
    dataDir: join(secrets, "signer"),
    token: signerToken(),
    networkPassphrase: passphrase(),
    vaultAddress: state.vaultAddress,
  });
}

const bytes = (value) => nativeToScVal(Buffer.from(value), { type: "bytes" });
const i128 = (value) => nativeToScVal(BigInt(value), { type: "i128" });
const u32 = (value) => nativeToScVal(value, { type: "u32" });
const vec = (items) => xdr.ScVal.scvVec(items);
/** A contract struct. Keys must be sorted. */
const struct = (fields) =>
  xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((key) => new xdr.ScMapEntry({ key: nativeToScVal(key, { type: "symbol" }), val: fields[key] })),
  );

/** Call a vault function. The fee payer only pays for it; the vault checks the ML-DSA signatures. */
async function invoke(fn, args = []) {
  const state = loadState();
  const { hash, result } = await send(
    connect(state),
    Keypair.fromSecret(feeSecret()),
    Operation.invokeContractFunction({ contract: state.vaultAddress, function: fn, args }),
  );
  return { hash, result: result ? scValToNative(result) : null };
}

function ownKeys(name, whose) {
  const path = join(secrets, name);
  if (!existsSync(path)) throw new Error(`the ${whose} key is not on this computer; do this where it is, such as your online dashboard`);
  return ml_dsa65.keygen(Buffer.from(readFileSync(path, "utf8").trim(), "hex"));
}
const loadGuardian = (name) => ownKeys(name, "guardian");
const loadOwner = () => ownKeys("owner.seed", "owner");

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
    networkId: networkIdFromPassphrase(passphrase()),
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
      if (err.code === "RPC_UNAVAILABLE") throw err;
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
  const { server } = connect(state);
  const feePayer = Keypair.fromSecret(feeSecret());
  const networkPassphrase = passphrase();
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
      networkPassphrase,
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
        sequence + 30,
        networkPassphrase,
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
  const signature = (signed) => signatureScVal({ ...signed, laneId: 0 });
  const { hash, result } = await invoke("report", [
    u32(0),
    nativeToScVal(step, { type: "u64" }),
    signature(a),
    signature(b),
  ]);
  const after = jsonSafe(await wallet.status());
  return {
    note: "Submitted two conflicting current-key signatures.",
    report: result,
    hash,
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

async function freeLane(wallet) {
  const taken = (await existingLanes(wallet)).map((lane) => lane.laneId);
  const laneId = [1, 2, 3, 4, 5, 6, 7].find((id) => !taken.includes(id));
  if (!laneId) throw new Error("a vault can have eight lanes, and this one has them all");
  return laneId;
}

const pendingRecoveryPath = join(secrets, "recovery-pending.json");

/**
 * Replace every lane key. The first call proposes new keys. If the vault's delay is short it
 * also finishes; otherwise run it again after the delay.
 */
export async function guardianRecover() {
  if (!existsSync(pendingRecoveryPath)) await proposeRecovery();
  const pending = JSON.parse(readFileSync(pendingRecoveryPath, "utf8"));
  const wait = pending.readyAt - Date.now();
  if (wait > 60_000) {
    return {
      note: "Recovery is proposed and the vault is frozen. Run this command again after readyAt.",
      readyAt: new Date(pending.readyAt).toISOString(),
    };
  }
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  const { hash } = await invoke("execute");
  const liveSeed = join(secrets, "signer", "master.seed");
  if (existsSync(liveSeed)) {
    copyFileSync(liveSeed, join(secrets, "signer", `master.seed.prev-${pending.stamp}`));
  }
  copyFileSync(join(secrets, `signer-recovery-${pending.stamp}`, "master.seed"), liveSeed);
  // Every lane now belongs to this wallet, so computers that were connected no longer are.
  computers().forEach(forgetComputer);
  if (loadState().lanes) saveState({ lanes: undefined });
  unlinkSync(pendingRecoveryPath);
  return {
    note: "The delay passed and the vault now uses the new lane keys.",
    executed: hash,
    lanes: pending.lanes,
    status: jsonSafe(await (await client()).status()),
  };
}

export async function proposeRecovery() {
  const wallet = await client();
  const state = loadState();
  const status = jsonSafe(await wallet.status());
  const lanes = await existingLanes(wallet);
  // Every recovery gets a new master seed. Reusing one would not recover from a stolen seed.
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const recovery = new KleidiSigner({
    dataDir: join(secrets, `signer-recovery-${stamp}`),
    token: "unused",
    networkPassphrase: passphrase(),
    vaultAddress: state.vaultAddress,
  });
  const newHashes = lanes.map(({ laneId, step }) => keyHash(recovery.derive(laneId, step + 1).publicKey));
  const message = ownerMessage({
    domain: "kleidi-recover",
    networkId: networkIdFromPassphrase(passphrase()),
    vaultAddress: state.vaultAddress,
    nonce: Number(status.recovery_nonce),
    extra: recoveryExtra(newHashes),
  });
  const sigs = ["guardian1.seed", "guardian2.seed"].map(loadGuardian).map((guardian) =>
    struct({
      public_key: bytes(guardian.publicKey),
      sig: bytes(ml_dsa65.sign(message, guardian.secretKey, { context: new Uint8Array() })),
    }),
  );
  const { hash } = await invoke("propose_lanes", [vec(newHashes.map(bytes)), vec(sigs)]);
  // A little extra, because the vault measures the delay from the ledger's clock.
  const readyAt = Date.now() + ((state.recoveryDelay ?? 15) + 2) * 1000;
  atomicWrite(
    pendingRecoveryPath,
    JSON.stringify({
      stamp,
      readyAt,
      proposed: hash,
      lanes: lanes.map(({ laneId, step }) => ({ laneId, installedStep: step + 1 })),
    }),
  );
  return { proposed: hash, readyAt: new Date(readyAt).toISOString() };
}

/** Sign an owner message and call the vault with it. */
async function ownerCall({ fn, domain, extra, nonceField = "owner_nonce", args = [], after = [] }) {
  const wallet = await client();
  const state = loadState();
  const status = jsonSafe(await wallet.status());
  const owner = loadOwner();
  const message = ownerMessage({
    domain,
    networkId: networkIdFromPassphrase(passphrase()),
    vaultAddress: state.vaultAddress,
    nonce: Number(status[nonceField]),
    extra,
  });
  const sig = ml_dsa65.sign(message, owner.secretKey, { context: new Uint8Array() });
  await invoke(fn, [...args, bytes(owner.publicKey), bytes(sig), ...after]);
  return jsonSafe(await wallet.status());
}

export async function ownerFreeze() {
  return ownerCall({ fn: "freeze", domain: "kleidi-freeze", after: [nativeToScVal(false)] });
}

export async function ownerUnfreeze() {
  return ownerCall({ fn: "unfreeze", domain: "kleidi-unfreeze" });
}

export async function cancelRecovery() {
  const status = await ownerCall({
    fn: "cancel_recovery",
    domain: "kleidi-cancel",
    nonceField: "recovery_nonce",
  });
  if (existsSync(pendingRecoveryPath)) unlinkSync(pendingRecoveryPath);
  return status;
}

/** Replace the whole policy. Recipients that are not listed lose access. */
export async function setPolicy({ maxPayment, dailyLimit, recipients }) {
  if (!recipients.length) throw new Error("policy needs at least one recipient");
  const status = await ownerCall({
    fn: "set_policy",
    domain: "kleidi-policy",
    extra: policyExtra({ recipients, maxPayment, dailyLimit }),
    args: [
      struct({
        recipients: vec(recipients.map(address)),
        max_payment: i128(maxPayment),
        daily_limit: i128(dailyLimit),
      }),
    ],
  });
  saveState({ recipients });
  return { status, recipients };
}

/** Add a payment lane with its own fee account, so it can pay at the same time as the others. */
export async function addLane(wanted, budget = 200000000n) {
  loadOwner(); // before anything is saved: a computer without the owner key cannot add a lane
  const wallet = await client();
  const laneId = wanted ?? (await freeLane(wallet));
  const feePath = join(secrets, `fee-payer-${laneId}.secret`);
  if (!existsSync(feePath)) writeFileSync(feePath, Keypair.random().secret(), { mode: 0o600 });
  await fund(connect(loadState()), Keypair.fromSecret(readFileSync(feePath, "utf8").trim()).publicKey());
  const { lanes } = loadState();
  if (lanes && !lanes.includes(laneId)) saveState({ lanes: [...lanes, laneId] });
  await installLane(laneId, keyHash(liveSigner().derive(laneId, 0).publicKey), budget);
  // Left from connecting a computer, if that stopped before its lane was added.
  forgetComputer(laneId);
  return { added: true, laneId, lane: jsonSafe(await wallet.lane(laneId)) };
}

async function installLane(laneId, hash, budget) {
  const extra = Buffer.alloc(52);
  extra.writeUInt32BE(laneId, 0);
  hash.copy(extra, 4);
  extra.writeBigUInt64BE(BigInt(budget) >> 64n, 36);
  extra.writeBigUInt64BE(BigInt(budget) & 0xffffffffffffffffn, 44);
  await ownerCall({ fn: "add_lane", domain: "kleidi-lane", extra, args: [u32(laneId), bytes(hash), i128(budget)] });
}

// ---------- other computers ----------
// A connected computer gets a lane of its own, with keys that come from a different seed. It never
// gets the owner or guardian keys, and this wallet never pays from that lane.

const computerDir = (laneId) => join(secrets, `computer-${laneId}`);
const computerFiles = (laneId) => ["master.seed", "fee-payer.secret"].map((name) => join(computerDir(laneId), name));

/** Lanes that were given to other computers. */
export const computers = () => [1, 2, 3, 4, 5, 6, 7].filter((laneId) => existsSync(computerFiles(laneId)[0]));

function forgetComputer(laneId) {
  for (const path of computerFiles(laneId)) if (existsSync(path)) unlinkSync(path);
}

export function connectionFile(laneId) {
  const state = loadState();
  const [seed, feePayer] = computerFiles(laneId).map((path) => readFileSync(path, "utf8").trim());
  return {
    kind: "kleidi-connection",
    about: "Private. This file can pay from your wallet, within your rules and this lane's daily budget. Use it on one computer, then delete it.",
    network: state.network,
    vault: state.vaultAddress,
    token: state.token,
    lane: laneId,
    seed,
    feePayer,
  };
}

export async function connectComputer(budget) {
  const state = loadState();
  const wallet = await client();
  const taken = (await existingLanes(wallet)).map((lane) => lane.laneId);
  const laneId = await freeLane(wallet);
  // Saved first: this wallet must not use the new lane, even if we stop halfway.
  saveState({ lanes: (state.lanes ?? taken).filter((id) => id !== laneId) });
  const signer = new KleidiSigner({ dataDir: computerDir(laneId), token: "unused", networkPassphrase: passphrase(), vaultAddress: state.vaultAddress });
  const [, feePath] = computerFiles(laneId);
  if (!existsSync(feePath)) writeFileSync(feePath, Keypair.random().secret(), { mode: 0o600 });
  await fund(connect(state), Keypair.fromSecret(readFileSync(feePath, "utf8").trim()).publicKey());
  await installLane(laneId, keyHash(signer.derive(laneId, 0).publicKey), budget);
  return connectionFile(laneId);
}
