#!/usr/bin/env node
/**
 * Deploy the private pool and allow the vault to deposit into it.
 * Never prints seeds.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Address, Keypair, Networks, hash as sha256, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { networkIdFromPassphrase, ownerMessage } from "../packages/encoding/src/index.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const secrets = join(root, ".secrets");

function run(cmd, args) {
  return execFileSync(cmd, args, {
    encoding: "utf8",
    cwd: root,
    env: { ...process.env, PATH: `/home/samuel/.local/bin:${process.env.PATH}` },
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

const wallet = JSON.parse(readFileSync(join(secrets, "wallet.json"), "utf8"));
const deployer = Keypair.fromSecret(readFileSync(join(secrets, "deployer.secret"), "utf8").trim());
curlFriendbot(deployer.publicKey());

run("stellar", ["contract", "build", "--manifest-path", "contracts/pool/Cargo.toml"]);
const wasmHash = lastLine(
  run("stellar", [
    "contract",
    "upload",
    "--wasm",
    "target/wasm32v1-none/release/kleidi_pool.wasm",
    "--source-account",
    deployer.secret(),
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
    deployer.secret(),
    "--network",
    "testnet",
    "--salt",
    salt,
    "--",
    "--token",
    wallet.token,
    "--denomination",
    "1000000",
    "--recipients",
    JSON.stringify([wallet.recipient]),
  ]),
);
if (!deployed.includes(poolAddress) && deployed.trim() !== poolAddress) {
  console.error("deployed id:", deployed);
  console.error("expected:", poolAddress);
}
curlFriendbot(poolAddress);

const recipients = [wallet.recipient, poolAddress];
const policy = xdr.ScVal.scvMap([
  new xdr.ScMapEntry({
    key: xdr.ScVal.scvSymbol("daily_limit"),
    val: nativeToScVal("200000000", { type: "i128" }),
  }),
  new xdr.ScMapEntry({
    key: xdr.ScVal.scvSymbol("max_payment"),
    val: nativeToScVal("50000000", { type: "i128" }),
  }),
  new xdr.ScMapEntry({
    key: xdr.ScVal.scvSymbol("recipients"),
    val: xdr.ScVal.scvVec(recipients.map((addr) => Address.fromString(addr).toScVal())),
  }),
]);
const extra = sha256(policy.toXDR());
const status = JSON.parse(
  lastLine(
    run("stellar", [
      "contract",
      "invoke",
      "--id",
      wallet.vaultAddress,
      "--source-account",
      deployer.secret(),
      "--network",
      "testnet",
      "--",
      "status",
    ]),
  ),
);
const owner = ml_dsa65.keygen(Buffer.from(readFileSync(join(secrets, "owner.seed"), "utf8").trim(), "hex"));
const message = ownerMessage({
  domain: "kleidi-policy",
  networkId: networkIdFromPassphrase(Networks.TESTNET),
  vaultAddress: wallet.vaultAddress,
  nonce: Number(status.owner_nonce),
  extra,
});
const sig = ml_dsa65.sign(message, owner.secretKey, { context: new Uint8Array() });
const policyPath = join(secrets, "pool-policy.json");
writeFileSync(
  policyPath,
  JSON.stringify({
    recipients,
    max_payment: "50000000",
    daily_limit: "200000000",
  }),
  { mode: 0o600 },
);
run("stellar", [
  "contract",
  "invoke",
  "--id",
  wallet.vaultAddress,
  "--source-account",
  deployer.secret(),
  "--network",
  "testnet",
  "--",
  "set_policy",
  "--policy",
  JSON.stringify({
    recipients,
    max_payment: "50000000",
    daily_limit: "200000000",
  }),
  "--owner_public_key",
  Buffer.from(owner.publicKey).toString("hex"),
  "--owner_sig",
  Buffer.from(sig).toString("hex"),
]);

wallet.poolAddress = poolAddress;
wallet.poolDenomination = "1000000";
wallet.recipients = recipients;
writeFileSync(join(secrets, "wallet.json"), JSON.stringify(wallet, null, 2), { mode: 0o600 });
console.log(poolAddress);
