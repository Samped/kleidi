#!/usr/bin/env node
/**
 * Generate an ML-DSA-65 keypair for the official Stellar ml_dsa_account example.
 * Writes the 32-byte seed to .secrets/ and prints only the public key hex.
 */
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const secretsDir = join(root, ".secrets");
const seedPath = join(secretsDir, "step1-mldsa.seed");

mkdirSync(secretsDir, { recursive: true, mode: 0o700 });

let seed;
if (existsSync(seedPath)) {
  seed = Buffer.from(readFileSync(seedPath, "utf8").trim(), "hex");
  if (seed.length !== 32) {
    throw new Error("existing ML-DSA seed file is not 32 bytes");
  }
} else {
  seed = randomBytes(32);
  writeFileSync(seedPath, seed.toString("hex"), { mode: 0o600 });
}

const { publicKey } = ml_dsa65.keygen(seed);
if (publicKey.length !== 1952) {
  throw new Error(`unexpected ML-DSA-65 public key length: ${publicKey.length}`);
}

process.stdout.write(`${Buffer.from(publicKey).toString("hex")}\n`);
