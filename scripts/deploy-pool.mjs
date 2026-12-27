#!/usr/bin/env node
/**
 * Deploy the private pool and allow the vault to deposit into it.
 * Never prints seeds.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair, Networks } from "@stellar/stellar-sdk";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { networkIdFromPassphrase, ownerMessage, policyExtra } from "../packages/encoding/src/index.ts";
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

function curlFriendbot(addr) {
  try {
    execFileSync("curl", ["-4", "-fsS", `https://friendbot.stellar.org/?addr=${addr}`], {
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    // Already funded is fine.
  }
}

/** Fixed deposit size in stroops. */
const amount = BigInt(process.env.KLEIDI_POOL_AMOUNT ?? 1_000_000);
const wallet = JSON.parse(readFileSync(join(secrets, "wallet.json"), "utf8"));
// Wallets made by `kleidi init` have no separate deployer, so the fee account deploys.
const deployerFile = [join(secrets, "deployer.secret"), join(secrets, "fee-payer.secret")].find(existsSync);
const deployer = Keypair.fromSecret(readFileSync(deployerFile, "utf8").trim());
const feePayer = Keypair.fromSecret(readFileSync(join(secrets, "fee-payer.secret"), "utf8").trim());
ensureIdentity(root, "kleidi-deployer", deployerFile);
curlFriendbot(deployer.publicKey());

run("stellar", ["contract", "build", "--manifest-path", "contracts/pool/Cargo.toml"]);
const wasmHash = lastLine(
  run("stellar", [
    "contract",
    "upload",
    "--wasm",
    "target/wasm32v1-none/release/kleidi_pool.wasm",
    "--source-account",
    "kleidi-deployer",
    "--network",
    "testnet",
  ]),
);
const salt = randomBytes(32).toString("hex");
const poolAddress = lastLine(
  run("stellar", [
    "contract",
    "id",
    "wasm",
    "--source-account",
    deployer.publicKey(),
    "--salt",
    salt,
    "--network",
    "testnet",
  ]),
);
const deployed = lastLine(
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
    "--token",
    wallet.token,
    "--denomination",
    amount.toString(),
    "--recipients",
    JSON.stringify([...new Set([wallet.recipient, feePayer.publicKey()])]),
  ]),
);
if (!deployed.includes(poolAddress) && deployed.trim() !== poolAddress) {
  console.error("deployed id:", deployed);
  console.error("expected:", poolAddress);
}
curlFriendbot(poolAddress);

const status = JSON.parse(
  lastLine(
    run("stellar", [
      "contract",
      "invoke",
      "--id",
      wallet.vaultAddress,
      "--source-account",
      "kleidi-deployer",
      "--network",
      "testnet",
      "--",
      "status",
    ]),
  ),
);
// Keep the current limits and recipients. Only swap the old pool for the new one.
const recipients = [
  ...(wallet.recipients ?? [wallet.recipient]).filter((item) => item !== wallet.poolAddress),
  poolAddress,
];
const policy = { recipients, max_payment: status.max_payment, daily_limit: status.daily_limit };
const extra = policyExtra({
  recipients,
  maxPayment: BigInt(status.max_payment),
  dailyLimit: BigInt(status.daily_limit),
});
const owner = ml_dsa65.keygen(Buffer.from(readFileSync(join(secrets, "owner.seed"), "utf8").trim(), "hex"));
const message = ownerMessage({
  domain: "kleidi-policy",
  networkId: networkIdFromPassphrase(Networks.TESTNET),
  vaultAddress: wallet.vaultAddress,
  nonce: Number(status.owner_nonce),
  extra,
});
const sig = ml_dsa65.sign(message, owner.secretKey, { context: new Uint8Array() });
run("stellar", [
  "contract",
  "invoke",
  "--id",
  wallet.vaultAddress,
  "--source-account",
  "kleidi-deployer",
  "--network",
  "testnet",
  "--",
  "set_policy",
  "--policy",
  JSON.stringify(policy),
  "--owner_public_key",
  Buffer.from(owner.publicKey).toString("hex"),
  "--owner_sig",
  Buffer.from(sig).toString("hex"),
]);

const poolNonce = JSON.parse(
  lastLine(
    run("stellar", [
      "contract",
      "invoke",
      "--id",
      wallet.vaultAddress,
      "--source-account",
      "kleidi-deployer",
      "--network",
      "testnet",
      "--",
      "status",
    ]),
  ),
).owner_nonce;
const poolExtra = Buffer.concat([
  Buffer.from(poolAddress, "utf8"),
  (() => {
    const buf = Buffer.alloc(16);
    buf.writeBigUInt64BE(0n, 0);
    buf.writeBigUInt64BE(amount, 8);
    return buf;
  })(),
]);
const poolMessage = ownerMessage({
  domain: "kleidi-pool",
  networkId: networkIdFromPassphrase(Networks.TESTNET),
  vaultAddress: wallet.vaultAddress,
  nonce: Number(poolNonce),
  extra: poolExtra,
});
const poolSig = ml_dsa65.sign(poolMessage, owner.secretKey, { context: new Uint8Array() });
run("stellar", [
  "contract",
  "invoke",
  "--id",
  wallet.vaultAddress,
  "--source-account",
  "kleidi-deployer",
  "--network",
  "testnet",
  "--",
  "set_pool",
  "--pool",
  poolAddress,
  "--denomination",
  amount.toString(),
  "--owner_public_key",
  Buffer.from(owner.publicKey).toString("hex"),
  "--owner_sig",
  Buffer.from(poolSig).toString("hex"),
]);

wallet.poolAddress = poolAddress;
wallet.poolDenomination = amount.toString();
wallet.recipients = recipients;
writeFileSync(join(secrets, "wallet.json"), JSON.stringify(wallet, null, 2), { mode: 0o600 });
console.log(poolAddress);
