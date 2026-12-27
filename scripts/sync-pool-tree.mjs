#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { syncLeaves } from "../packages/pool/src/index.ts";
import { ensureIdentity, stellarArgs } from "./stellar-source.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const secrets = join(root, ".secrets");

function invoke(poolAddress, args) {
  const out = execFileSync(
    "stellar",
    stellarArgs(root, [
      "contract",
      "invoke",
      "--id",
      poolAddress,
      "--source-account",
      "kleidi-fee-payer",
      "--network",
      "testnet",
      "--send=no",
      "--",
      ...args,
    ]),
    {
      encoding: "utf8",
      cwd: root,
      env: { ...process.env, PATH: `${process.env.HOME}/.local/bin:${process.env.PATH}` },
    },
  );
  const lines = out.split("\n").map((line) => line.trim()).filter(Boolean);
  return lines[lines.length - 1].replaceAll('"', "");
}

/** Copy the on-chain leaves into the local pool state. Saved notes are kept. */
export function syncPoolTree() {
  const { poolAddress } = JSON.parse(readFileSync(join(secrets, "wallet.json"), "utf8"));
  if (!poolAddress) throw new Error("pool is not deployed");
  ensureIdentity(root, "kleidi-fee-payer", join(secrets, "fee-payer.secret"));
  const next = Number(invoke(poolAddress, ["next_index"]));
  const leaves = [];
  for (let i = 0; i < next; i++) {
    leaves.push(BigInt("0x" + invoke(poolAddress, ["leaf", "--index", String(i)])).toString());
  }
  return { leaves: leaves.length, ...syncLeaves(leaves) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(syncPoolTree()));
}
