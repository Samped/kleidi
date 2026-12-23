import { writeFileSync } from "node:fs";
import { createNote, proveWithdraw } from "../packages/pool/src/index.ts";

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
pub const FIXTURE_PUBS: [[u8; 32]; 4] = [
    [${field(proof.publicSignals[0])}],
    [${field(proof.publicSignals[1])}],
    [${field(proof.publicSignals[2])}],
    [${field(proof.publicSignals[3])}],
];
`;
writeFileSync(new URL("../contracts/pool/src/fixture.rs", import.meta.url), rust);
console.log("fixture written");
process.exit(0);
