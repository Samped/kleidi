#!/usr/bin/env node
/**
 * Live testnet pool: vault deposits a fixed note, withdraw with a Groth16 proof,
 * then reject a reused nullifier. Never prints note secrets.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import { Kleidi } from "../packages/sdk/src/index.ts";
import { findNoteIndex, markNoteSpent, prepareNote, proveWithdraw } from "../packages/pool/src/index.ts";
import { syncPoolTree } from "./sync-pool-tree.mjs";
import { ensureIdentity, stellarArgs } from "./stellar-source.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const secrets = join(root, ".secrets");
const walletState = JSON.parse(readFileSync(join(secrets, "wallet.json"), "utf8"));
const feePayer = Keypair.fromSecret(readFileSync(join(secrets, "fee-payer.secret"), "utf8").trim());
ensureIdentity(root, "kleidi-fee-payer", join(secrets, "fee-payer.secret"));

const wallet = await Kleidi.create({
  vaultAddress: walletState.vaultAddress,
  token: walletState.token,
  signerUrl: walletState.signerUrl ?? "http://127.0.0.1:8787",
  signerToken: readFileSync(join(secrets, "signer.token"), "utf8").trim(),
  feePayerSecret: feePayer.secret(),
  recipients: walletState.recipients ?? [walletState.recipient],
  poolAddress: walletState.poolAddress,
  poolDenomination: walletState.poolDenomination,
  passportAddress: walletState.passportAddress,
});

function invoke(args) {
  const result = spawnSync(
    "stellar",
    stellarArgs(root, [
      "contract",
      "invoke",
      "--id",
      walletState.poolAddress,
      "--source-account",
      "kleidi-fee-payer",
      "--network",
      "testnet",
      "--",
      ...args,
    ]),
    {
      encoding: "utf8",
      cwd: root,
      env: { ...process.env, PATH: `${process.env.HOME}/.local/bin:${process.env.PATH}` },
    },
  );
  // The CLI prints the transaction hash and errors on stderr.
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  if (result.status !== 0) throw new Error(`pool ${args[0]} failed: ${result.error ?? output}`);
  return output;
}

/** Only the pool's Spent error (#5) counts. A network failure must not pass the test. */
function requireSpent(err) {
  if (!/Error\(Contract, #5\)/.test(String(err.message))) throw err;
  return true;
}

function txHash(output) {
  const match = output.match(/Signing transaction: ([0-9a-f]{64})/)
    ?? output.match(/explorer\/testnet\/tx\/([0-9a-f]{64})/);
  if (!match) throw new Error("no transaction hash in the CLI output");
  return match[1];
}

const { note } = await prepareNote();
const commitment = BigInt(note.commitment).toString(16).padStart(64, "0");
const deposited = await wallet.depositPool({
  commitment,
  requestId: `pool-deposit-${Date.now()}`,
});
syncPoolTree();
const index = findNoteIndex(note.commitment);
const amount = BigInt(walletState.poolDenomination ?? 1_000_000);
const withdrawn = await proveWithdraw({
  index,
  amount,
  recipient: walletState.recipient,
});
const dir = mkdtempSync(join(tmpdir(), "kleidi-pool-"));
const proofPath = join(dir, "proof.json");
writeFileSync(
  proofPath,
  JSON.stringify({
    a: withdrawn.proof.a,
    b: withdrawn.proof.b,
    c: withdrawn.proof.c,
  }),
);
const paid = invoke([
  "withdraw",
  "--proof-file-path",
  proofPath,
  "--root",
  BigInt(withdrawn.root).toString(16).padStart(64, "0"),
  "--nullifier",
  withdrawn.nullifier,
  "--recipient",
  walletState.recipient,
]);

let replayRejected = false;
try {
  invoke([
    "withdraw",
    "--proof-file-path",
    proofPath,
    "--root",
    BigInt(withdrawn.root).toString(16).padStart(64, "0"),
    "--nullifier",
    withdrawn.nullifier,
    "--recipient",
    walletState.recipient,
  ]);
} catch (err) {
  replayRejected = requireSpent(err);
}

const otherRecipient = feePayer.publicKey();
const otherProof = await proveWithdraw({
  index,
  amount,
  recipient: otherRecipient,
});
const otherProofPath = join(dir, "proof-other.json");
writeFileSync(
  otherProofPath,
  JSON.stringify({
    a: otherProof.proof.a,
    b: otherProof.proof.b,
    c: otherProof.proof.c,
  }),
);
let otherRecipientRejected = false;
try {
  invoke([
    "withdraw",
    "--proof-file-path",
    otherProofPath,
    "--root",
    BigInt(otherProof.root).toString(16).padStart(64, "0"),
    "--nullifier",
    otherProof.nullifier,
    "--recipient",
    otherRecipient,
  ]);
} catch (err) {
  otherRecipientRejected = requireSpent(err);
}

markNoteSpent(index);

console.log(
  JSON.stringify(
    {
      pool: walletState.poolAddress,
      vault: walletState.vaultAddress,
      deposited: deposited.hash,
      withdrawn: txHash(paid),
      replayRejected,
      otherRecipientRejected,
    },
    null,
    2,
  ),
);
// snarkjs keeps worker threads open, so exit explicitly.
process.exit(replayRejected && otherRecipientRejected ? 0 : 1);
