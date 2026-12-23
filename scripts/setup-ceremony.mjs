#!/usr/bin/env node
/**
 * Build passport and withdraw keys from the public Perpetual Powers of Tau.
 * Phase 1 is the published ceremony file. Phase 2 is a local contribution
 * because independent contributors are not available in this environment.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as snarkjs from "snarkjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "circuits", "build");
const ptau = join(root, "circuits", "ptau", "ppot_0080_14.ptau");
mkdirSync(out, { recursive: true });

function run(cmd, args) {
  execFileSync(cmd, args, {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, PATH: `/home/samuel/.local/bin:${process.env.PATH}` },
  });
}

if (!existsSync(ptau)) {
  throw new Error("missing circuits/ptau/ppot_0080_14.ptau");
}

for (const name of ["passport", "withdraw"]) {
  run("circom", [`circuits/${name}.circom`, "--r1cs", "--wasm", "--sym", "-o", "circuits/build"]);
  const r1cs = join(out, `${name}.r1cs`);
  const zkey0 = join(out, `${name}_0000.zkey`);
  const zkey = join(out, `${name}_final.zkey`);
  await snarkjs.zKey.newZKey(r1cs, ptau, zkey0);
  await snarkjs.zKey.contribute(
    zkey0,
    zkey,
    "kleidi-local-phase2",
    randomBytes(32).toString("hex"),
  );
  const vkey = await snarkjs.zKey.exportVerificationKey(zkey);
  writeFileSync(join(out, `${name}_verification_key.json`), JSON.stringify(vkey, null, 2));
  if (name === "passport") {
    writeFileSync(join(out, "verification_key.json"), JSON.stringify(vkey, null, 2));
  }
}

console.log("ceremony keys ready");
process.exit(0);
