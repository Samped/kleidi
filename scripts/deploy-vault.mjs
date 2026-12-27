#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { Asset, Keypair, Networks } from "@stellar/stellar-sdk";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { ensureToken, KleidiSigner } from "../packages/signer/src/index.ts";
import { keyHash } from "../packages/encoding/src/index.ts";
import { ensureIdentity, stellarArgs } from "./stellar-source.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const secrets = join(root, ".secrets");
mkdirSync(secrets, { recursive: true, mode: 0o700 });
chmodSync(secrets, 0o700);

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

function keypairFile(name) {
  const path = join(secrets, name);
  if (existsSync(path)) return Keypair.fromSecret(readFileSync(path, "utf8").trim());
  const kp = Keypair.random();
  writeFileSync(path, kp.secret(), { mode: 0o600 });
  return kp;
}

async function friendbot(addr) {
  const res = await fetch(`https://friendbot.stellar.org/?addr=${addr}`);
  if (!res.ok) {
    const body = await res.text();
    if (addr.startsWith("G")) {
      const existing = await fetch(`https://horizon-testnet.stellar.org/accounts/${addr}`);
      if (existing.ok) return;
    } else if (res.status === 400) {
      return;
    }
    throw new Error(`friendbot ${addr}: ${res.status} ${body}`);
  }
}

const deployer = keypairFile("deployer.secret");
const feePayer = keypairFile("fee-payer.secret");
const recipient = keypairFile("recipient.secret");
ensureIdentity(root, "kleidi-deployer", join(secrets, "deployer.secret"));
await friendbot(deployer.publicKey());
await friendbot(feePayer.publicKey());
await friendbot(recipient.publicKey());

run("stellar", [
  "contract",
  "build",
  "--manifest-path",
  "contracts/vault/Cargo.toml",
]);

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
  // Fallback: deploy with a temporary constructor, then we cannot rotate easily.
  // Prefer failing loudly so we can fix precomputation.
  throw new Error(`could not precompute vault address; wasm hash ${wasmHash}`);
}

const token = Asset.native().contractId(Networks.TESTNET);
writeFileSync(
  join(secrets, "wallet.json"),
  JSON.stringify(
    {
      vaultAddress,
      token,
      recipient: recipient.publicKey(),
      recipients: [recipient.publicKey()],
      signerUrl: "http://127.0.0.1:8787",
      salt,
      wasmHash,
    },
    null,
    2,
  ),
  { mode: 0o600 },
);

const signerToken = ensureToken(join(secrets, "signer.token"));
const signer = new KleidiSigner({
  dataDir: join(secrets, "signer"),
  token: signerToken,
  networkPassphrase: Networks.TESTNET,
  vaultAddress,
});

// Owner and guardians are separate seeds, not the agent lane seed.
function sideKey(name) {
  const path = join(secrets, name);
  if (!existsSync(path)) writeFileSync(path, randomBytes(32).toString("hex"), { mode: 0o600 });
  const seed = Buffer.from(readFileSync(path, "utf8").trim(), "hex");
  if (seed.length !== 32 || seed.every((byte) => byte === seed[0])) {
    throw new Error(`${name} is missing or uses a predictable repeated-byte seed`);
  }
  return seed;
}

const owner = ml_dsa65.keygen(sideKey("owner.seed"));
const g1 = ml_dsa65.keygen(sideKey("guardian1.seed"));
const g2 = ml_dsa65.keygen(sideKey("guardian2.seed"));
const g3 = ml_dsa65.keygen(sideKey("guardian3.seed"));
const lane0 = signer.derive(0, 0);

const deployed = lastLine(run("stellar", [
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
]));

if (!deployed.includes(vaultAddress) && deployed.trim() !== vaultAddress) {
  console.error("deployed id:", deployed);
  console.error("expected:", vaultAddress);
}

await friendbot(vaultAddress);
console.log(vaultAddress);
