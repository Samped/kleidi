#!/usr/bin/env node
/**
 * Compile the passport circuit and run a local Groth16 setup.
 * This is a demo ceremony, not a production powers-of-tau event.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as snarkjs from "snarkjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "circuits", "build");
mkdirSync(out, { recursive: true });

function run(cmd, args) {
  execFileSync(cmd, args, {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, PATH: `/home/samuel/.local/bin:${process.env.PATH}` },
  });
}

run("circom", [
  "circuits/passport.circom",
  "--r1cs",
  "--wasm",
  "--sym",
  "-o",
  "circuits/build",
]);

const ptau0 = join(out, "pot13_0000.ptau");
const ptau1 = join(out, "pot13_0001.ptau");
const ptauFinal = join(out, "pot13_final.ptau");
if (!existsSync(ptauFinal)) {
  await snarkjs.powersOfTau.newAccumulator(await snarkjs.curves.getCurveFromName("bn128"), 13, ptau0);
  await snarkjs.powersOfTau.contribute(ptau0, ptau1, "kleidi-demo", "kleidi-passport-entropy");
  await snarkjs.powersOfTau.preparePhase2(ptau1, ptauFinal);
}

const r1cs = join(out, "passport.r1cs");
const zkey0 = join(out, "passport_0000.zkey");
const zkey = join(out, "passport_final.zkey");
await snarkjs.zKey.newZKey(r1cs, ptauFinal, zkey0);
await snarkjs.zKey.contribute(zkey0, zkey, "kleidi-demo-phase2", "kleidi-passport-phase2");
const vkey = await snarkjs.zKey.exportVerificationKey(zkey);
writeFileSync(join(out, "verification_key.json"), JSON.stringify(vkey, null, 2));
console.log("passport circuit ready");
process.exit(0);
