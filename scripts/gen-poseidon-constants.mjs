#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import poseidonConstants from "../node_modules/circomlibjs/src/poseidon_constants.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function bytes32(hex) {
  const h = hex.replace(/^0x/, "").padStart(64, "0");
  const parts = [];
  for (let i = 0; i < 64; i += 2) parts.push(`0x${h.slice(i, i + 2)}`);
  return `[${parts.join(", ")}]`;
}

function emitT(t) {
  const idx = t - 2;
  const c = poseidonConstants.C[idx];
  const m = poseidonConstants.M[idx];
  let out = `pub const C_T${t}: [[u8; 32]; ${c.length}] = [\n`;
  for (const item of c) out += `    ${bytes32(item)},\n`;
  out += `];\n\n`;
  out += `pub const M_T${t}: [[[u8; 32]; ${t}]; ${t}] = [\n`;
  for (const row of m) {
    out += `    [\n`;
    for (const item of row) out += `        ${bytes32(item)},\n`;
    out += `    ],\n`;
  }
  out += `];\n`;
  return out;
}

const rust = `// Generated from circomlibjs Poseidon constants. Do not edit by hand.
#![allow(dead_code)]

${emitT(3)}
${emitT(4)}
`;

writeFileSync(join(root, "contracts/pool/src/poseidon_constants.rs"), rust);
console.log("wrote contracts/pool/src/poseidon_constants.rs");
