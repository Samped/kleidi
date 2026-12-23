#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import { atomicWrite } from "../packages/shared/src/index.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const secrets = join(root, ".secrets");
const wallet = JSON.parse(readFileSync(join(secrets, "wallet.json"), "utf8"));
const feePayer = Keypair.fromSecret(readFileSync(join(secrets, "fee-payer.secret"), "utf8").trim());

function invoke(args) {
  const out = execFileSync(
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
      "--send=no",
      "--",
      ...args,
    ],
    {
      encoding: "utf8",
      cwd: root,
      env: { ...process.env, PATH: `/home/samuel/.local/bin:${process.env.PATH}` },
    },
  );
  const lines = out.split("\n").map((line) => line.trim()).filter(Boolean);
  return lines[lines.length - 1].replaceAll('"', "");
}

const next = Number(invoke(["next_index"]));
const leaves = [];
for (let i = 0; i < next; i++) {
  const hex = invoke(["leaf", "--index", String(i)]);
  leaves.push(BigInt("0x" + hex).toString());
}
atomicWrite(
  join(secrets, "pool", "state.json"),
  JSON.stringify({ leaves, notes: [] }, null, 2),
);
console.log(JSON.stringify({ next, leaves: leaves.length }));
