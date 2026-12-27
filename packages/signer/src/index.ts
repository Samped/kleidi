import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import {
  depositIntentHash,
  intentHash,
  keyHash,
  networkIdFromPassphrase,
  paymentMessage,
  PUBLIC_KEY_LEN,
} from "@kleidi/encoding";
import { atomicWrite, log, readJson, sha256Hex } from "@kleidi/shared";

export type PendingPayment = {
  requestId: string;
  laneId: number;
  step: number;
  intentHash: string;
  nextKeyHash: string;
  to: string;
  amount: string;
  quotedPrice: string;
  requestHash: string;
  signedEntryXdr?: string;
  validUntilLedger?: number;
  txHash?: string;
  commitmentHex?: string;
  /** Someone else sends the transaction, such as an x402 facilitator. */
  handedOver?: boolean;
  /** What wallet.fetch needs to collect this purchase from the seller later. */
  purchase?: string;
  /** Times in milliseconds. Missing on payments made before they were recorded. */
  createdAt?: number;
  confirmedAt?: number;
  status: "pending" | "submitted" | "confirmed" | "failed";
};

export type SignerConfig = {
  dataDir: string;
  token: string;
  networkPassphrase: string;
  vaultAddress: string;
  host?: string;
  port?: number;
  maxBodyBytes?: number;
};

const MAX_BODY_DEFAULT = 64 * 1024;

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage, maxBytes: number): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.from(chunk);
    size += buf.length;
    if (size > maxBytes) {
      const err: any = new Error("request body too large");
      err.code = "BAD_REQUEST";
      throw err;
    }
    chunks.push(buf);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function authOk(req: IncomingMessage, token: string): boolean {
  const header = req.headers.authorization ?? "";
  const got = header.startsWith("Bearer ") ? header.slice(7) : "";
  const a = Buffer.from(got);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

function assertHex(value: string, bytes: number, name: string) {
  if (!/^[0-9a-fA-F]+$/.test(value) || value.length !== bytes * 2) {
    const err: any = new Error(`${name} must be ${bytes} bytes of hex`);
    err.code = "BAD_REQUEST";
    throw err;
  }
}

export class KleidiSigner {
  constructor(private cfg: SignerConfig) {
    mkdirSync(cfg.dataDir, { recursive: true, mode: 0o700 });
    const seedPath = this.seedPath();
    if (!existsSync(seedPath)) {
      writeFileSync(seedPath, randomBytes(32).toString("hex"), { mode: 0o600 });
    }
  }

  private seedPath() {
    return join(this.cfg.dataDir, "master.seed");
  }
  private recordsPath() {
    return join(this.cfg.dataDir, "records.json");
  }
  private pendingPath(laneId: number) {
    return join(this.cfg.dataDir, `pending-${laneId}.json`);
  }
  private legacyPendingPath() {
    return join(this.cfg.dataDir, "pending.json");
  }

  private masterSeed(): Buffer {
    return Buffer.from(readFileSync(this.seedPath(), "utf8").trim(), "hex");
  }

  derive(laneId: number, step: number) {
    if (!Number.isInteger(laneId) || laneId < 0 || laneId > 7) {
      throw new Error("laneId out of range");
    }
    if (!Number.isInteger(step) || step < 0) {
      throw new Error("step out of range");
    }
    const seed = Buffer.from(
      hkdfSync(
        "sha256",
        this.masterSeed(),
        Buffer.concat([
          networkIdFromPassphrase(this.cfg.networkPassphrase),
          Buffer.from(this.cfg.vaultAddress, "utf8"),
        ]),
        Buffer.from(`kleidi-lane-${laneId}-step-${step}`, "utf8"),
        32,
      ),
    );
    return ml_dsa65.keygen(seed);
  }

  records(): Record<string, PendingPayment> {
    return readJson(this.recordsPath(), {});
  }

  saveRecords(records: Record<string, PendingPayment>) {
    atomicWrite(this.recordsPath(), JSON.stringify(records, null, 2));
  }

  pending(laneId?: number): PendingPayment | null {
    if (laneId !== undefined) {
      const current = readJson<PendingPayment | null>(this.pendingPath(laneId), null);
      if (current) return current;
    }
    const legacy = readJson<PendingPayment | null>(this.legacyPendingPath(), null);
    if (legacy && (laneId === undefined || legacy.laneId === laneId)) return legacy;
    if (laneId === undefined) {
      for (let i = 0; i < 8; i++) {
        const item = readJson<PendingPayment | null>(this.pendingPath(i), null);
        if (item) return item;
      }
    }
    return null;
  }

  pendingAll(): PendingPayment[] {
    const out: PendingPayment[] = [];
    const legacy = readJson<PendingPayment | null>(this.legacyPendingPath(), null);
    if (legacy) out.push(legacy);
    for (let i = 0; i < 8; i++) {
      const item = readJson<PendingPayment | null>(this.pendingPath(i), null);
      if (item) out.push(item);
    }
    return out;
  }

  savePending(pending: PendingPayment | null, laneId: number) {
    atomicWrite(this.pendingPath(laneId), JSON.stringify(pending, null, 2));
    const legacy = readJson<PendingPayment | null>(this.legacyPendingPath(), null);
    if (legacy && legacy.laneId === laneId) {
      atomicWrite(this.legacyPendingPath(), "null");
    }
  }

  signPayment(input: {
    requestId: string;
    laneId: number;
    step: number;
    signaturePayloadHex: string;
    token: string;
    to: string;
    amount: string;
    quotedPrice?: string;
    requestHash?: string;
    commitmentHex?: string;
    /** Set when someone else sends the transaction, such as an x402 facilitator. */
    handedOver?: string;
    purchase?: string;
  }) {
    if (!input.requestId || input.requestId.length > 128) {
      const err: any = new Error("invalid requestId");
      err.code = "BAD_REQUEST";
      throw err;
    }
    assertHex(input.signaturePayloadHex, 32, "signaturePayload");
    const records = this.records();
    if (records[input.requestId]?.status === "confirmed") {
      const err: any = new Error("requestId already paid");
      err.code = "PENDING";
      throw err;
    }
    const pending = this.pending(input.laneId);
    if (pending && pending.requestId !== input.requestId) {
      const err: any = new Error("another payment is pending on this lane");
      err.code = "PENDING";
      throw err;
    }
    const intent = input.commitmentHex
      ? depositIntentHash({
          pool: input.to,
          vault: this.cfg.vaultAddress,
          commitment: Buffer.from(input.commitmentHex, "hex"),
        })
      : intentHash({
          token: input.token,
          from: this.cfg.vaultAddress,
          to: input.to,
          amount: BigInt(input.amount),
        });
    if (
      pending &&
      pending.requestId === input.requestId &&
      (pending.intentHash !== intent.toString("hex") || pending.step !== input.step)
    ) {
      const err: any = new Error("pending requestId cannot change intent or step");
      err.code = "PENDING";
      throw err;
    }

    // Only one payment can succeed per lane step, so signing again at the same step is safe.
    // At a new step, the earlier attempt may be what used up the old one. Sign again only when
    // another confirmed payment is known to have used it.
    const prior = records[input.requestId];
    if (prior && (prior.laneId !== input.laneId || prior.step !== input.step)) {
      const usedByOther = Object.values(records).some(
        (rec) =>
          rec.requestId !== input.requestId &&
          rec.laneId === prior.laneId &&
          rec.step === prior.step &&
          rec.status === "confirmed",
      );
      if (!usedByOther) {
        const err: any = new Error(
          "an earlier attempt for this requestId may have been paid; check the vault history before using a new requestId",
        );
        err.code = "PENDING";
        throw err;
      }
    }

    const current = this.derive(input.laneId, input.step);
    const next = this.derive(input.laneId, input.step + 1);
    const nextHash = keyHash(next.publicKey);
    const payload = Buffer.from(input.signaturePayloadHex, "hex");
    const message = paymentMessage({
      networkId: networkIdFromPassphrase(this.cfg.networkPassphrase),
      vaultAddress: this.cfg.vaultAddress,
      laneId: input.laneId,
      step: input.step,
      signaturePayload: payload,
      nextKeyHash: nextHash,
      intentHash: intent,
    });
    const sig = ml_dsa65.sign(message, current.secretKey, { context: new Uint8Array() });
    if (current.publicKey.length !== PUBLIC_KEY_LEN) {
      throw new Error("unexpected public key length");
    }

    const record: PendingPayment = {
      requestId: input.requestId,
      laneId: input.laneId,
      step: input.step,
      intentHash: intent.toString("hex"),
      nextKeyHash: nextHash.toString("hex"),
      to: input.to,
      amount: input.amount,
      quotedPrice: input.quotedPrice ?? input.amount,
      requestHash: input.requestHash ?? sha256Hex(input.requestId),
      commitmentHex: input.commitmentHex,
      handedOver: input.handedOver ? true : undefined,
      purchase: input.purchase,
      createdAt: prior ? prior.createdAt : Date.now(),
      status: "pending",
    };
    records[input.requestId] = record;
    this.saveRecords(records);
    this.savePending(record, input.laneId);
    log("info", "signed payment", { requestId: input.requestId, laneId: input.laneId, step: input.step });

    return {
      publicKeyHex: Buffer.from(current.publicKey).toString("hex"),
      nextKeyHashHex: nextHash.toString("hex"),
      intentHashHex: intent.toString("hex"),
      signatureHex: Buffer.from(sig).toString("hex"),
      signaturePayloadHex: input.signaturePayloadHex,
      laneId: input.laneId,
    };
  }

  saveEntry(requestId: string, signedEntryXdr: string[] | string, validUntilLedger?: number) {
    const records = this.records();
    const rec = records[requestId];
    if (!rec) return;
    rec.signedEntryXdr = Array.isArray(signedEntryXdr) ? signedEntryXdr.join(",") : signedEntryXdr;
    if (validUntilLedger) rec.validUntilLedger = validUntilLedger;
    rec.status = "submitted";
    records[requestId] = rec;
    this.saveRecords(records);
    this.savePending(rec, rec.laneId);
  }

  mark(requestId: string, status: PendingPayment["status"], txHash?: string) {
    const allowed: PendingPayment["status"][] = ["pending", "submitted", "confirmed", "failed"];
    if (!allowed.includes(status)) {
      const err: any = new Error("invalid receipt status");
      err.code = "BAD_REQUEST";
      throw err;
    }
    const records = this.records();
    const rec = records[requestId];
    if (!rec) return;
    if (rec.status === "confirmed" && status !== "confirmed") {
      const err: any = new Error("confirmed receipt cannot change status");
      err.code = "BAD_REQUEST";
      throw err;
    }
    if (status === "confirmed") {
      if (!txHash || !/^[0-9a-fA-F]{64}$/.test(txHash)) {
        const err: any = new Error("confirmed receipt requires a transaction hash");
        err.code = "BAD_REQUEST";
        throw err;
      }
    }
    if (status === "confirmed" && rec.status !== "confirmed") rec.confirmedAt = Date.now();
    rec.status = status;
    if (txHash) rec.txHash = txHash;
    records[requestId] = rec;
    this.saveRecords(records);
    if (status === "confirmed" || status === "failed") {
      if (this.pending(rec.laneId)?.requestId === requestId) this.savePending(null, rec.laneId);
    } else this.savePending(rec, rec.laneId);
  }
}

export function startSigner(cfg: SignerConfig) {
  const signer = new KleidiSigner(cfg);
  const host = cfg.host ?? "127.0.0.1";
  const port = cfg.port ?? 8787;
  const maxBody = cfg.maxBodyBytes ?? MAX_BODY_DEFAULT;
  if (host !== "127.0.0.1" && host !== "::1" && host !== "localhost") {
    throw new Error("signer must bind to a loopback address");
  }
  const server = createServer(async (req, res) => {
    const requestId = randomBytes(8).toString("hex");
    try {
      if (!authOk(req, cfg.token)) {
        log("warn", "unauthorized signer request", { requestId, path: req.url });
        return json(res, 401, { error: "unauthorized" });
      }
      const url = new URL(req.url ?? "/", `http://${host}`);
      if (req.method === "GET" && url.pathname === "/health") {
        return json(res, 200, { ok: true, pid: process.pid, vault: cfg.vaultAddress });
      }
      if (req.method === "GET" && url.pathname === "/ready") {
        return json(res, 200, { ok: true, pending: signer.pendingAll().length });
      }
      if (req.method === "GET" && url.pathname === "/pending") {
        return json(res, 200, { pending: signer.pending(), pendingAll: signer.pendingAll() });
      }
      if (req.method === "GET" && url.pathname.startsWith("/receipt/")) {
        const id = decodeURIComponent(url.pathname.slice("/receipt/".length));
        return json(res, 200, { receipt: signer.records()[id] ?? null });
      }
      if (req.method === "POST" && url.pathname === "/sign-payment") {
        const body = await readBody(req, maxBody);
        return json(res, 200, signer.signPayment(body));
      }
      if (req.method === "POST" && url.pathname === "/mark") {
        const body = await readBody(req, maxBody);
        signer.mark(body.requestId, body.status, body.txHash);
        return json(res, 200, { ok: true });
      }
      if (req.method === "POST" && url.pathname === "/save-entry") {
        const body = await readBody(req, maxBody);
        signer.saveEntry(body.requestId, body.signedEntryXdr, body.validUntilLedger);
        return json(res, 200, { ok: true });
      }
      if (req.method === "POST" && url.pathname === "/public-key") {
        const body = await readBody(req, maxBody);
        const keys = signer.derive(body.laneId ?? 0, body.step ?? 0);
        return json(res, 200, {
          publicKeyHex: Buffer.from(keys.publicKey).toString("hex"),
          keyHashHex: keyHash(keys.publicKey).toString("hex"),
        });
      }
      return json(res, 404, { error: "not found" });
    } catch (err: any) {
      log("error", "signer request failed", { requestId, error: err.message, code: err.code });
      return json(res, 400, { error: err.message, code: err.code ?? "SIGNER_ERROR" });
    }
  });
  server.listen(port, host);
  const shutdown = () => {
    log("info", "signer shutting down");
    server.close();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  return { server, signer };
}

export function ensureToken(path: string): string {
  if (existsSync(path)) return readFileSync(path, "utf8").trim();
  const token = randomBytes(32).toString("hex");
  writeFileSync(path, token, { mode: 0o600 });
  return token;
}

export function requestIdHash(requestId: string): string {
  return sha256Hex(requestId);
}
