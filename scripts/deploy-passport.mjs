#!/usr/bin/env node
/**
 * Deploy the on-chain passport verifier and publish the current issuer root.
 * Never prints seeds.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import { publicRoot } from "../packages/passport/src/index.ts";
import { ensureIdentity, stellarArgs } from "./stellar-source.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const secrets = join(root, ".secrets");

function run(cmd, args) {
  const finalArgs = cmd === "stellar" ? stellarArgs(root, args) : args;
  return execFileSync(cmd, finalArgs, {
    encoding: "utf8",
    cwd: root,
    env: { ...process.env, PATH: `${process.env.HOME}/.local/bin:${process.env.PATH}` },
  }).trim();
}

function lastLine(text) {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  return lines[lines.length - 1];
}

const wallet = JSON.parse(readFileSync(join(secrets, "wallet.json"), "utf8"));
// Wallets made by `kleidi init` have no separate deployer, so the fee account deploys.
const deployerFile = [join(secrets, "deployer.secret"), join(secrets, "fee-payer.secret")].find(existsSync);
const deployer = Keypair.fromSecret(readFileSync(deployerFile, "utf8").trim());
ensureIdentity(root, "kleidi-deployer", deployerFile);
const issuer = Keypair.fromSecret(readFileSync(join(secrets, "fee-payer.secret"), "utf8").trim());
const rootHex = BigInt(await publicRoot()).toString(16).padStart(64, "0");

run("stellar", ["contract", "build", "--manifest-path", "contracts/passport/Cargo.toml"]);
const wasmHash = lastLine(
  run("stellar", [
    "contract",
    "upload",
    "--wasm",
    "target/wasm32v1-none/release/kleidi_passport.wasm",
    "--source-account",
    "kleidi-deployer",
    "--network",
    "testnet",
  ]),
);
const salt = randomBytes(32).toString("hex");
const passportAddress = lastLine(
  run("stellar", [
    "contract",
    "deploy",
    "--wasm-hash",
    wasmHash,
    "--source-account",
    "kleidi-deployer",
    "--network",
    "testnet",
    "--salt",
    salt,
    "--",
    "--issuer",
    issuer.publicKey(),
    "--root",
    rootHex,
  ]),
);
wallet.passportAddress = passportAddress.startsWith("C") ? passportAddress : lastLine(passportAddress);
writeFileSync(join(secrets, "wallet.json"), JSON.stringify(wallet, null, 2), { mode: 0o600 });
console.log(wallet.passportAddress);
