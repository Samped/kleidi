import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNote, proveWithdraw } from "../packages/pool/src/index.ts";

// Use a throwaway folder so the fixture note never enters the real pool state.
const dir = mkdtempSync(join(tmpdir(), "kleidi-fixture-"));
process.env.KLEIDI_DATA_DIR = dir;
const { note } = await createNote();
const proof = await proveWithdraw({
  index: note.index,
  recipient: "GBK7SNST2SCLXQBDRYFPK5X6XCOO23VUA4OIFZKQ4E765MG5L62SPNU2",
});

function arr(hex) {
  return hex.match(/../g).map((b) => `0x${b}`).join(", ");
}
function field(decimal) {
  const hex = BigInt(decimal).toString(16).padStart(64, "0");
  return arr(hex);
}

const rust = `pub const FIXTURE_A: [u8; 64] = [${arr(proof.proof.a)}];
pub const FIXTURE_B: [u8; 128] = [${arr(proof.proof.b)}];
pub const FIXTURE_C: [u8; 64] = [${arr(proof.proof.c)}];
pub const FIXTURE_PUBS: [[u8; 32]; 5] = [
    [${field(proof.publicSignals[0])}],
    [${field(proof.publicSignals[1])}],
    [${field(proof.publicSignals[2])}],
    [${field(proof.publicSignals[3])}],
    [${field(proof.publicSignals[4])}],
];
`;
writeFileSync(new URL("../contracts/pool/src/fixture.rs", import.meta.url), rust);
rmSync(dir, { recursive: true });
console.log("fixture written");
process.exit(0);
