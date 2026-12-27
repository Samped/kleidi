#!/usr/bin/env node
/**
 * Build passport and withdraw keys from the public Perpetual Powers of Tau.
 * Phase 1 is the published ceremony file. Phase 2 is a local contribution
 * because independent contributors are not available in this environment.
 *
 * Usage: setup-ceremony.mjs passport|withdraw
 * New keys do not match contracts that are already deployed. Notes in a pool
 * deployed with old withdraw keys need those old keys, so they are backed up.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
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
    env: { ...process.env, PATH: `${process.env.HOME}/.local/bin:${process.env.PATH}` },
  });
}

if (!existsSync(ptau)) {
  throw new Error("missing circuits/ptau/ppot_0080_14.ptau");
}

const names = process.argv.slice(2);
if (!names.length || names.some((name) => !["passport", "withdraw"].includes(name))) {
  throw new Error("usage: setup-ceremony.mjs passport|withdraw");
}

for (const name of names) {
  if (existsSync(join(out, `${name}_final.zkey`))) {
    const backup = join(out, `backup-${name}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
    mkdirSync(backup);
    for (const file of [`${name}_final.zkey`, `${name}_verification_key.json`, `${name}_js`]) {
      if (existsSync(join(out, file))) cpSync(join(out, file), join(backup, file), { recursive: true });
    }
    console.log(`previous ${name} keys saved in ${backup}`);
  }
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
