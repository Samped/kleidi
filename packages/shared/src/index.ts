export * from "./payments.ts";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type LogLevel = "debug" | "info" | "warn" | "error";

const SECRET_KEYS = /seed|secret|token|authorization|private/i;

export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SECRET_KEYS.test(key) ? "[redacted]" : redact(inner);
    }
    return out;
  }
  return value;
}

export function log(level: LogLevel, message: string, fields: Record<string, unknown> = {}) {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    message,
    ...(redact(fields) as Record<string, unknown>),
  });
  if (level === "error") console.error(line);
  else console.error(line);
}

export function atomicWrite(path: string, data: string, mode = 0o600) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  writeFileSync(tmp, data, { mode });
  renameSync(tmp, path);
}

/**
 * Folder that holds .secrets and circuits/build. Inside this repository it is the
 * repository root. For an installed package it is KLEIDI_HOME or the current folder.
 */
export function projectRoot(): string {
  if (process.env.KLEIDI_HOME) return process.env.KLEIDI_HOME;
  const here = dirname(fileURLToPath(import.meta.url));
  return here.split(/[\\/]/).includes("node_modules") ? process.cwd() : join(here, "../../..");
}

/** Compiled circuits and proving keys. */
export function circuitsDir(rootDir: string): string {
  return process.env.KLEIDI_CIRCUITS_DIR ?? join(rootDir, "circuits", "build");
}

/** Private data folder. Tests set KLEIDI_DATA_DIR so they never touch real wallet state. */
export function dataDir(rootDir: string): string {
  return process.env.KLEIDI_DATA_DIR ?? join(rootDir, ".secrets");
}

export function readJson<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

export function sha256Hex(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

export function consumeReceipt(dir: string, requestId: string): boolean {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = `${dir}/consumed-receipts.json`;
  const used = readJson<Record<string, true>>(path, {});
  if (used[requestId]) return false;
  used[requestId] = true;
  atomicWrite(path, JSON.stringify(used, null, 2));
  return true;
}

export function receiptPays(
  receipt: {
    status?: string;
    to?: string;
    amount?: string;
    quotedPrice?: string;
    txHash?: string;
    chainVerified?: boolean;
  } | null | undefined,
  recipient: string,
  price: bigint,
): boolean {
  if (!receipt || receipt.status !== "confirmed" || receipt.to !== recipient) return false;
  if (!receipt.txHash || receipt.chainVerified !== true) return false;
  try {
    if (BigInt(receipt.amount ?? "0") < price) return false;
    if (receipt.quotedPrice != null && receipt.quotedPrice !== "" && BigInt(receipt.quotedPrice) < price) {
      return false;
    }
  } catch {
    return false;
  }
  return true;
}

export function requireEnv(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value) throw new Error(`missing required config ${name}`);
  return value;
}
