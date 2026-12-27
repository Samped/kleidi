import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as snarkjs from "snarkjs";
import { fieldFromLabel, hash } from "../../passport/src/index.ts";
import { atomicWrite, dataDir, readJson } from "../../shared/src/index.ts";

const LEVELS = 8;
const ZERO = 0n;
const rootDir = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const buildDir = join(rootDir, "circuits", "build");
const DENOMINATION = 1000000n;

export type PoolNote = {
  secret: string;
  nullifierSecret: string;
  commitment: string;
  /** Position in the on-chain tree, or -1 while the deposit is not known to be there. */
  index: number;
  spent: boolean;
};

type PoolState = {
  leaves: string[];
  notes: PoolNote[];
};

function poolDir() {
  return join(dataDir(rootDir), "pool");
}

function statePath() {
  return join(poolDir(), "state.json");
}

function keyPath() {
  return join(poolDir(), "note.key");
}

function noteKey(): Buffer {
  mkdirSync(poolDir(), { recursive: true, mode: 0o700 });
  if (!existsSync(keyPath())) {
    atomicWrite(keyPath(), randomBytes(32).toString("hex"));
  }
  return Buffer.from(readFileSync(keyPath(), "utf8").trim(), "hex");
}

export function encryptNote(note: PoolNote): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", noteKey(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(note), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, body]).toString("base64");
}

export function decryptNote(blob: string): PoolNote {
  const raw = Buffer.from(blob, "base64");
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const body = raw.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", noteKey(), iv);
  decipher.setAuthTag(tag);
  const json = Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
  return JSON.parse(json) as PoolNote;
}

function loadState(): PoolState {
  const raw = readJson<{ leaves: string[]; notes: Array<string | PoolNote> }>(statePath(), {
    leaves: [],
    notes: [],
  });
  const state = {
    leaves: raw.leaves,
    notes: raw.notes.map((note) => (typeof note === "string" ? decryptNote(note) : note)),
  };
  // Older versions stored notes as plain JSON. Encrypt them on first use.
  if (raw.notes.some((note) => typeof note !== "string")) saveState(state);
  return state;
}

function saveState(state: PoolState) {
  mkdirSync(poolDir(), { recursive: true, mode: 0o700 });
  const stored = { leaves: state.leaves, notes: state.notes.map(encryptNote) };
  atomicWrite(statePath(), JSON.stringify(stored, null, 2));
}

/** Replace the local tree with the on-chain leaves. Notes are always kept. */
export function syncLeaves(leaves: string[]): { notes: number; inTree: number } {
  const state = loadState();
  const notes = state.notes.map((note) => ({ ...note, index: leaves.indexOf(note.commitment) }));
  saveState({ leaves, notes });
  return { notes: notes.length, inTree: notes.filter((note) => note.index >= 0).length };
}

export function findNoteIndex(commitment: string): number {
  const note = loadState().notes.find((item) => item.commitment === commitment);
  if (!note || note.index < 0) throw new Error("note is not in the on-chain tree");
  return note.index;
}

export function markNoteSpent(index: number) {
  const state = loadState();
  const note = state.notes.find((item) => item.index === index);
  if (!note) throw new Error("note is missing");
  note.spent = true;
  saveState(state);
}

function fieldBytes(value: bigint): string {
  return value.toString(16).padStart(64, "0");
}

export function amountField(amount: bigint): bigint {
  return amount;
}

async function merkle(leaves: bigint[], index: number) {
  const padded = leaves.slice();
  while (padded.length < 2 ** LEVELS) padded.push(ZERO);
  const layers: bigint[][] = [padded];
  for (let level = 0; level < LEVELS; level++) {
    const current = layers[level]!;
    const next: bigint[] = [];
    for (let i = 0; i < current.length; i += 2) {
      next.push(await hash([current[i]!, current[i + 1]!]));
    }
    layers.push(next);
  }
  const pathElements: string[] = [];
  const pathIndices: number[] = [];
  let idx = index;
  for (let level = 0; level < LEVELS; level++) {
    pathElements.push(layers[level]![idx ^ 1]!.toString());
    pathIndices.push(idx & 1);
    idx >>= 1;
  }
  return { root: layers[LEVELS]![0]!.toString(), pathElements, pathIndices };
}

/** Create a note and save it before any deposit, so a crash cannot lose its secrets. */
export async function prepareNote(): Promise<{ note: PoolNote; encrypted: string }> {
  const secret = BigInt("0x" + randomBytes(31).toString("hex"));
  const nullifierSecret = BigInt("0x" + randomBytes(31).toString("hex"));
  const commitment = await hash([secret, nullifierSecret]);
  const state = loadState();
  const note: PoolNote = {
    secret: secret.toString(),
    nullifierSecret: nullifierSecret.toString(),
    commitment: commitment.toString(),
    index: -1,
    spent: false,
  };
  state.notes.push(note);
  saveState(state);
  return { note, encrypted: encryptNote(note) };
}

export async function commitNote(note: PoolNote): Promise<PoolNote> {
  const state = loadState();
  const saved = state.notes.find((item) => item.commitment === note.commitment);
  if (!saved) throw new Error("pool note was not prepared");
  if (!state.leaves.includes(note.commitment)) state.leaves.push(note.commitment);
  saved.index = state.leaves.indexOf(note.commitment);
  saveState(state);
  return saved;
}

export async function createNote(): Promise<{ note: PoolNote; encrypted: string }> {
  const prepared = await prepareNote();
  return { ...prepared, note: await commitNote(prepared.note) };
}

export async function proveWithdraw(opts: { index: number; recipient: string; amount?: bigint }) {
  const state = loadState();
  const note = state.notes.find((item) => item.index === opts.index);
  if (opts.index < 0 || !note || note.spent) throw new Error("note is missing or spent");
  const amount = opts.amount ?? DENOMINATION;
  const recipient = fieldFromLabel(opts.recipient);
  const nullifier = await hash([BigInt(note.nullifierSecret), BigInt(note.commitment)]);
  const { root, pathElements, pathIndices } = await merkle(
    state.leaves.map((leaf) => BigInt(leaf)),
    opts.index,
  );
  const input = {
    secret: note.secret,
    nullifierSecret: note.nullifierSecret,
    pathElements,
    pathIndices,
    root,
    nullifierHash: nullifier.toString(),
    recipient: recipient.toString(),
    amount: amount.toString(),
  };
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    input,
    join(buildDir, "withdraw_js", "withdraw.wasm"),
    join(buildDir, "withdraw_final.zkey"),
  );
  return {
    proof: chainProof(proof),
    root,
    nullifier: fieldBytes(nullifier),
    recipient: opts.recipient,
    amount: amount.toString(),
    publicSignals,
    encrypted: encryptNote(note),
  };
}

function be32(decimal: string): Buffer {
  return Buffer.from(BigInt(decimal).toString(16).padStart(64, "0"), "hex");
}

function chainProof(proof: any) {
  const g1 = (point: string[]) => Buffer.concat([be32(point[0]!), be32(point[1]!)]);
  const g2 = (point: string[][]) =>
    Buffer.concat([be32(point[0]![1]!), be32(point[0]![0]!), be32(point[1]![1]!), be32(point[1]![0]!)]);
  return {
    a: g1(proof.pi_a).toString("hex"),
    b: g2(proof.pi_b).toString("hex"),
    c: g1(proof.pi_c).toString("hex"),
  };
}

export { DENOMINATION };
