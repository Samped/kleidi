import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createNote,
  decryptNote,
  encryptNote,
  findNoteIndex,
  prepareNote,
  proveWithdraw,
  syncLeaves,
} from "./src/index.ts";

// Never touch the real pool notes.
const dir = mkdtempSync(join(tmpdir(), "kleidi-pool-"));
process.env.KLEIDI_DATA_DIR = dir;
const statePath = join(dir, "pool", "state.json");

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
assert.equal(proof.publicSignals.length, 5);
assert.equal(proof.publicSignals[1], proof.root);

// Notes are encrypted on disk and saved before the deposit.
const { note: second } = await prepareNote();
let stored = readFileSync(statePath, "utf8");
assert.ok(!stored.includes(note.secret) && !stored.includes(second.secret));
assert.equal(JSON.parse(stored).notes.length, 2);

// Syncing from the chain keeps every note and fixes its position.
assert.deepEqual(syncLeaves(["123", second.commitment]), { notes: 2, inTree: 1 });
assert.equal(findNoteIndex(second.commitment), 1);
assert.throws(() => findNoteIndex(note.commitment), /not in the on-chain tree/);
await proveWithdraw({ index: 1, recipient: proof.recipient });
assert.deepEqual(syncLeaves([note.commitment, second.commitment]), { notes: 2, inTree: 2 });

// Plain notes written by older versions are encrypted on first use.
mkdirSync(join(dir, "pool"), { recursive: true });
writeFileSync(statePath, JSON.stringify({ leaves: [note.commitment], notes: [{ ...note, index: 0 }] }));
assert.equal(findNoteIndex(note.commitment), 0);
stored = readFileSync(statePath, "utf8");
assert.ok(!stored.includes(note.secret));

console.log("pool note and proof ok");
process.exit(0);
