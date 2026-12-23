import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPoseidon } from "circomlibjs";
import * as snarkjs from "snarkjs";
import { atomicWrite, readJson } from "../../shared/src/index.ts";

const LEVELS = 8;
const ZERO = 0n;
const rootDir = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const buildDir = join(rootDir, "circuits", "build");

export type PassportRecord = {
  agentId: string;
  policy: string;
  commitment: string;
  expiry: number;
  revoked: boolean;
};

export type PassportProof = {
  proof: unknown;
  publicSignals: string[];
  policy: string;
  provider: string;
  requestId: string;
  now: number;
};

type TreeState = {
  leaves: string[];
  records: PassportRecord[];
};

let poseidonPromise: Promise<any> | null = null;

async function poseidon() {
  if (!poseidonPromise) poseidonPromise = buildPoseidon();
  return poseidonPromise;
}

export async function hash(values: Array<bigint | number | string>): Promise<bigint> {
  const p = await poseidon();
  return p.F.toObject(p(values.map((v) => p.F.e(v))));
}

export function fieldFromLabel(label: string): bigint {
  const digest = createHash("sha256").update(label).digest();
  return BigInt("0x" + digest.toString("hex")) >> 3n;
}

function treePath() {
  return join(rootDir, ".secrets", "passport", "tree.json");
}

function secretsDir() {
  return join(rootDir, ".secrets", "passport");
}

export function artifactsReady(): boolean {
  return (
    existsSync(join(buildDir, "passport_js", "passport.wasm")) &&
    existsSync(join(buildDir, "passport_final.zkey")) &&
    existsSync(join(buildDir, "verification_key.json"))
  );
}

function emptyTree(): TreeState {
  return { leaves: [], records: [] };
}

export function loadTree(): TreeState {
  return readJson(treePath(), emptyTree());
}

export function saveTree(tree: TreeState) {
  mkdirSync(secretsDir(), { recursive: true, mode: 0o700 });
  atomicWrite(treePath(), JSON.stringify(tree, null, 2));
}

function paddedLeaves(leaves: string[]): bigint[] {
  if (leaves.length > 2 ** LEVELS) {
    throw new Error("passport tree is full");
  }
  const padded = leaves.map((leaf) => BigInt(leaf));
  while (padded.length < 2 ** LEVELS) padded.push(ZERO);
  return padded;
}

async function merkleRootAndPath(leaves: bigint[], index: number) {
  if (leaves.length !== 2 ** LEVELS) {
    throw new Error("merkle leaves must be padded to tree size");
  }
  const layers: bigint[][] = [leaves.slice()];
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
    const layer = layers[level]!;
    pathElements.push(layer[idx ^ 1]!.toString());
    pathIndices.push(idx & 1);
    idx >>= 1;
  }
  return {
    root: layers[LEVELS]![0]!.toString(),
    pathElements,
    pathIndices,
  };
}

async function currentRoot(tree: TreeState): Promise<string> {
  return (await merkleRootAndPath(paddedLeaves(tree.leaves), 0)).root;
}

export async function issuePassport(opts: {
  agentId: string;
  policy: string;
  ttlSeconds?: number;
}): Promise<{ secret: string; record: PassportRecord }> {
  const tree = loadTree();
  if (tree.records.some((record) => record.agentId === opts.agentId && !record.revoked)) {
    throw new Error(`passport already issued for ${opts.agentId}`);
  }
  const secret = BigInt("0x" + randomBytes(31).toString("hex"));
  const expiry = Math.floor(Date.now() / 1000) + (opts.ttlSeconds ?? 3600);
  const commitment = await hash([secret, BigInt(expiry), fieldFromLabel(opts.policy)]);
  const record: PassportRecord = {
    agentId: opts.agentId,
    policy: opts.policy,
    commitment: commitment.toString(),
    expiry,
    revoked: false,
  };
  tree.leaves.push(commitment.toString());
  tree.records.push(record);
  saveTree(tree);
  const secretPath = join(secretsDir(), `${opts.agentId}.secret`);
  atomicWrite(secretPath, secret.toString());
  return { secret: secret.toString(), record };
}

export async function ensurePassport(opts: {
  agentId: string;
  policy: string;
  ttlSeconds?: number;
}): Promise<PassportRecord> {
  const tree = loadTree();
  const existing = tree.records.find((record) => record.agentId === opts.agentId && !record.revoked);
  if (existing) return existing;
  return (await issuePassport(opts)).record;
}

export function loadAgentSecret(agentId: string): string {
  return readFileSync(join(secretsDir(), `${agentId}.secret`), "utf8").trim();
}

export async function revokePassport(agentId: string) {
  const tree = loadTree();
  const idx = tree.records.findIndex((r) => r.agentId === agentId);
  if (idx < 0) throw new Error("unknown agent");
  tree.records[idx]!.revoked = true;
  tree.leaves[idx] = "0";
  saveTree(tree);
}

export async function provePassport(opts: {
  agentId: string;
  policy: string;
  provider: string;
  requestId: string;
  now?: number;
}): Promise<PassportProof> {
  if (!artifactsReady()) throw new Error("run npm run setup:passport first");
  const tree = loadTree();
  const idx = tree.records.findIndex((r) => r.agentId === opts.agentId && !r.revoked);
  if (idx < 0) throw new Error("agent is not approved");
  const record = tree.records[idx]!;
  if (record.policy !== opts.policy) throw new Error("passport policy mismatch");
  const secret = BigInt(loadAgentSecret(opts.agentId));
  const { root, pathElements, pathIndices } = await merkleRootAndPath(paddedLeaves(tree.leaves), idx);
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const input = {
    secret: secret.toString(),
    expiry: record.expiry.toString(),
    pathElements,
    pathIndices,
    root,
    policy: fieldFromLabel(opts.policy).toString(),
    provider: fieldFromLabel(opts.provider).toString(),
    request: fieldFromLabel(opts.requestId).toString(),
    now: now.toString(),
  };
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    input,
    join(buildDir, "passport_js", "passport.wasm"),
    join(buildDir, "passport_final.zkey"),
  );
  return {
    proof,
    publicSignals,
    policy: opts.policy,
    provider: opts.provider,
    requestId: opts.requestId,
    now,
  };
}

export async function verifyPassport(
  passport: PassportProof,
  expected: {
    policy: string;
    provider: string;
    requestId: string;
    maxAgeSeconds?: number;
    consumeNullifier?: boolean;
  },
): Promise<{ ok: true; nullifier: string; root: string }> {
  if (!artifactsReady()) throw new Error("run npm run setup:passport first");
  const vkey = JSON.parse(readFileSync(join(buildDir, "verification_key.json"), "utf8"));
  const ok = await snarkjs.groth16.verify(vkey, passport.publicSignals, passport.proof);
  if (!ok) throw new Error("invalid passport proof");

  const tree = loadTree();
  const root = await currentRoot(tree);
  if (passport.publicSignals.length !== 7) throw new Error("unexpected public signals");
  const [commitment, nullifier, proofRoot, policy, provider, request, now] = passport.publicSignals;
  if (proofRoot !== root) throw new Error("passport root is stale or revoked");
  if (policy !== fieldFromLabel(expected.policy).toString()) throw new Error("policy mismatch");
  if (provider !== fieldFromLabel(expected.provider).toString()) throw new Error("provider mismatch");
  if (request !== fieldFromLabel(expected.requestId).toString()) throw new Error("request mismatch");
  const nowNum = Number(now);
  const wall = Math.floor(Date.now() / 1000);
  if (Math.abs(wall - nowNum) > (expected.maxAgeSeconds ?? 120)) {
    throw new Error("passport proof is expired");
  }
  if (!commitment || !nullifier) throw new Error("missing public outputs");

  const usedPath = join(secretsDir(), "nullifiers.json");
  const used = readJson<Record<string, true>>(usedPath, {});
  if (used[nullifier]) throw new Error("passport proof already used");
  if (expected.consumeNullifier !== false) {
    used[nullifier] = true;
    mkdirSync(secretsDir(), { recursive: true, mode: 0o700 });
    atomicWrite(usedPath, JSON.stringify(used, null, 2));
  }
  return { ok: true, nullifier, root };
}

export async function publicRoot(): Promise<string> {
  return currentRoot(loadTree());
}
