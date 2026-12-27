#!/usr/bin/env node
/**
 * Deploy a new vault from the current wasm. Rotates owner and guardian seeds,
 * keeps fee-payer keys, and starts a fresh signer directory because lane keys
 * are bound to the vault address. Never prints seeds.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Asset, Keypair, Networks } from "@stellar/stellar-sdk";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { ensureToken, KleidiSigner } from "../packages/signer/src/index.ts";
import { keyHash } from "../packages/encoding/src/index.ts";
import { ensureIdentity, stellarArgs } from "./stellar-source.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const secrets = join(root, ".secrets");
mkdirSync(secrets, { recursive: true, mode: 0o700 });

function run(cmd, args) {
  const finalArgs = cmd === "stellar" ? stellarArgs(root, args) : args;
  return execFileSync(cmd, finalArgs, {
    encoding: "utf8",
    cwd: root,
    env: { ...process.env, PATH: `${process.env.HOME}/.local/bin:${process.env.PATH}` },
  }).trim();
}

function lastLine(text) {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines[lines.length - 1];
}

function curlFriendbot(addr) {
  try {
    execFileSync("curl", ["-4", "-fsS", `https://friendbot.stellar.org/?addr=${addr}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    const horizon = addr.startsWith("G")
      ? `https://horizon-testnet.stellar.org/accounts/${addr}`
      : `https://horizon-testnet.stellar.org/accounts/${addr}`;
    try {
      execFileSync("curl", ["-4", "-fsS", horizon], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      throw err;
    }
  }
}

function keypairFile(name) {
  const path = join(secrets, name);
  if (!existsSync(path)) throw new Error(`missing ${name}`);
  return Keypair.fromSecret(readFileSync(path, "utf8").trim());
}

function sideKey(name) {
  return Buffer.from(readFileSync(join(secrets, name), "utf8").trim(), "hex");
}

function rotateSideKey(name) {
  const path = join(secrets, name);
  if (existsSync(path)) {
    renameSync(path, `${path}.prev-${stamp}`);
  }
  writeFileSync(path, randomBytes(32).toString("hex"), { mode: 0o600 });
}

const oldWalletPath = join(secrets, "wallet.json");
if (!existsSync(oldWalletPath)) throw new Error("missing .secrets/wallet.json");
const oldWallet = JSON.parse(readFileSync(oldWalletPath, "utf8"));
writeFileSync(join(secrets, "wallet.prev.json"), JSON.stringify(oldWallet, null, 2), { mode: 0o600 });

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const oldSigner = join(secrets, "signer");
if (existsSync(oldSigner)) {
  renameSync(oldSigner, join(secrets, `signer-prev-${stamp}`));
}

const deployer = keypairFile("deployer.secret");
const feePayer = keypairFile("fee-payer.secret");
const recipient = keypairFile("recipient.secret");
ensureIdentity(root, "kleidi-deployer", join(secrets, "deployer.secret"));
curlFriendbot(deployer.publicKey());
curlFriendbot(feePayer.publicKey());
curlFriendbot(recipient.publicKey());

run("stellar", ["contract", "build", "--manifest-path", "contracts/vault/Cargo.toml"]);

const wasm = "target/wasm32v1-none/release/kleidi_vault.wasm";
const salt = randomBytes(32).toString("hex");
const wasmHash = lastLine(
  run("stellar", [
    "contract",
    "upload",
    "--wasm",
    wasm,
    "--source-account",
    "kleidi-deployer",
    "--network",
    "testnet",
  ]),
);

const vaultAddress = lastLine(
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
if (!vaultAddress.startsWith("C")) {
  throw new Error(`could not precompute vault address; wasm hash ${wasmHash}`);
}

const token = Asset.native().contractId(Networks.TESTNET);
const signerToken = ensureToken(join(secrets, "signer.token"));
const signer = new KleidiSigner({
  dataDir: join(secrets, "signer"),
  token: signerToken,
  networkPassphrase: Networks.TESTNET,
  vaultAddress,
});

rotateSideKey("owner.seed");
rotateSideKey("guardian1.seed");
rotateSideKey("guardian2.seed");
rotateSideKey("guardian3.seed");
const owner = ml_dsa65.keygen(sideKey("owner.seed"));
const g1 = ml_dsa65.keygen(sideKey("guardian1.seed"));
const g2 = ml_dsa65.keygen(sideKey("guardian2.seed"));
const g3 = ml_dsa65.keygen(sideKey("guardian3.seed"));
const lane0 = signer.derive(0, 0);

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
    token,
    "--lane0_key_hash",
    keyHash(lane0.publicKey).toString("hex"),
    "--owner_key_hash",
    keyHash(owner.publicKey).toString("hex"),
    "--guardians",
    JSON.stringify([
      keyHash(g1.publicKey).toString("hex"),
      keyHash(g2.publicKey).toString("hex"),
      keyHash(g3.publicKey).toString("hex"),
    ]),
    "--recipients",
    JSON.stringify([recipient.publicKey()]),
    "--max_payment",
    "50000000",
    "--daily_limit",
    "200000000",
    "--recovery_delay",
    "15",
  ]),
);

if (!deployed.includes(vaultAddress) && deployed.trim() !== vaultAddress) {
  console.error("deployed id:", deployed);
  console.error("expected:", vaultAddress);
}

curlFriendbot(vaultAddress);

const wallet = {
  vaultAddress,
  token,
  recipient: recipient.publicKey(),
  recipients: [recipient.publicKey()],
  signerUrl: "http://127.0.0.1:8787",
  salt,
  wasmHash,
  previousVaultAddress: oldWallet.vaultAddress,
  // The passport contract does not depend on the vault.
  ...(oldWallet.passportAddress ? { passportAddress: oldWallet.passportAddress } : {}),
};
writeFileSync(oldWalletPath, JSON.stringify(wallet, null, 2), { mode: 0o600 });
console.log(vaultAddress);
