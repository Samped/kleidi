#!/usr/bin/env node
/**
 * Live testnet pool: deposit a fixed note, withdraw with a Groth16 proof,
 * then reject a reused nullifier. Never prints note secrets.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import { createNote, proveWithdraw } from "../packages/pool/src/index.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const secrets = join(root, ".secrets");
const wallet = JSON.parse(readFileSync(join(secrets, "wallet.json"), "utf8"));
const feePayer = Keypair.fromSecret(readFileSync(join(secrets, "fee-payer.secret"), "utf8").trim());

function invoke(args) {
  return execFileSync(
    "stellar",
    [
      "contract",
      "invoke",
      "--id",
      wallet.poolAddress,
      "--source-account",
      feePayer.secret(),
      "--network",
      "testnet",
      "--",
      ...args,
    ],
    {
      encoding: "utf8",
      cwd: root,
      env: { ...process.env, PATH: `/home/samuel/.local/bin:${process.env.PATH}` },
    },
  );
}

const { note } = await createNote();
const commitment = BigInt(note.commitment).toString(16).padStart(64, "0");
const deposited = invoke([
  "deposit",
  "--from",
  feePayer.publicKey(),
  "--commitment",
  commitment,
]);
const withdrawn = await proveWithdraw({
  index: note.index,
  recipient: wallet.recipient,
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
  wallet.recipient,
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
    wallet.recipient,
  ]);
} catch {
  replayRejected = true;
}

console.log(
  JSON.stringify(
    {
      pool: wallet.poolAddress,
      deposited: deposited.trim().split("\n").pop(),
      withdrawn: paid.trim().split("\n").pop(),
      replayRejected,
    },
    null,
    2,
  ),
);
if (!replayRejected) process.exit(1);
