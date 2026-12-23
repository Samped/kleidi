#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const vkey = JSON.parse(
  readFileSync(join(root, "circuits", "build", "withdraw_verification_key.json"), "utf8"),
);

function be32(decimal) {
  const hex = BigInt(decimal).toString(16).padStart(64, "0");
  const parts = [];
  for (let i = 0; i < 64; i += 2) parts.push(`0x${hex.slice(i, i + 2)}`);
  return `[${parts.join(", ")}]`;
}

function g1(point) {
  return `[${be32(point[0]).slice(1, -1)}, ${be32(point[1]).slice(1, -1)}]`;
}

function g2(point) {
  // snarkjs stores Fp2 as [c0, c1]. Soroban wants c1 || c0 for each coordinate.
  return `[${be32(point[0][1]).slice(1, -1)}, ${be32(point[0][0]).slice(1, -1)}, ${be32(point[1][1]).slice(1, -1)}, ${be32(point[1][0]).slice(1, -1)}]`;
}

const rust = `use soroban_sdk::{
    crypto::bn254::{Bn254G1Affine, Bn254G2Affine},
    Env, Vec,
};

pub struct VerificationKey {
    pub alpha: Bn254G1Affine,
    pub beta: Bn254G2Affine,
    pub gamma: Bn254G2Affine,
    pub delta: Bn254G2Affine,
    pub ic: Vec<Bn254G1Affine>,
}

pub fn verification_key(env: &Env) -> VerificationKey {
    let mut ic = Vec::new(env);
    for point in [
${vkey.IC.map((point) => `        Bn254G1Affine::from_array(env, &${g1(point)}),`).join("\n")}
    ] {
        ic.push_back(point);
    }
    VerificationKey {
        alpha: Bn254G1Affine::from_array(env, &${g1(vkey.vk_alpha_1)}),
        beta: Bn254G2Affine::from_array(env, &${g2(vkey.vk_beta_2)}),
        gamma: Bn254G2Affine::from_array(env, &${g2(vkey.vk_gamma_2)}),
        delta: Bn254G2Affine::from_array(env, &${g2(vkey.vk_delta_2)}),
        ic,
    }
}
`;

writeFileSync(join(root, "contracts/pool/src/vk.rs"), rust);
console.log("wrote contracts/pool/src/vk.rs");
