import { strict as assert } from "node:assert";
import { createNote, decryptNote, encryptNote, proveWithdraw } from "./src/index.ts";

const { note, encrypted } = await createNote();
const decoded = decryptNote(encrypted);
assert.equal(decoded.commitment, note.commitment);
assert.equal(decryptNote(encryptNote(note)).secret, note.secret);

const proof = await proveWithdraw({
  index: note.index,
  recipient: "GBK7SNST2SCLXQBDRYFPK5X6XCOO23VUA4OIFZKQ4E765MG5L62SPNU2",
});
assert.equal(proof.proof.a.length, 128);
assert.equal(proof.proof.b.length, 256);
assert.equal(proof.proof.c.length, 128);
assert.equal(proof.publicSignals[0], proof.root);
console.log("pool note and proof ok");
process.exit(0);
