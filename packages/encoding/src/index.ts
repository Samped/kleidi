import { createHash } from "node:crypto";
import { Address, StrKey, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
export { RpcUnavailableError, openRpc } from "./rpc.ts";

export const PUBLIC_KEY_LEN = 1952;
export const SIGNATURE_LEN = 3309;
export const DOMAIN = "kleidi-v1";

export type BytesLike = Uint8Array | Buffer;

function sha256(data: BytesLike): Buffer {
  return createHash("sha256").update(data).digest();
}

function concat(parts: BytesLike[]): Buffer {
  return Buffer.concat(parts.map((p) => Buffer.from(p)));
}

function u32be(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}

function u64be(n: bigint | number): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(n));
  return b;
}

export function networkIdFromPassphrase(passphrase: string): Buffer {
  return sha256(Buffer.from(passphrase, "utf8"));
}

export function addressStrkeyBytes(address: string): Buffer {
  if (!(address.startsWith("C") || address.startsWith("G"))) {
    throw new Error(`unsupported address: ${address}`);
  }
  return Buffer.from(address, "utf8");
}

export function keyHash(publicKey: BytesLike): Buffer {
  if (publicKey.length !== PUBLIC_KEY_LEN) {
    throw new Error(`ML-DSA-65 public key must be ${PUBLIC_KEY_LEN} bytes`);
  }
  return sha256(publicKey);
}

export function intentXdr(opts: {
  token: string;
  from: string;
  to: string;
  amount: bigint;
}): Buffer {
  const vec = xdr.ScVal.scvVec([
    Address.fromString(opts.token).toScVal(),
    nativeToScVal("transfer", { type: "symbol" }),
    Address.fromString(opts.from).toScVal(),
    Address.fromString(opts.to).toScVal(),
    nativeToScVal(opts.amount, { type: "i128" }),
  ]);
  return Buffer.from(vec.toXDR());
}

export function intentHash(opts: {
  token: string;
  from: string;
  to: string;
  amount: bigint;
}): Buffer {
  return sha256(intentXdr(opts));
}

export function depositIntentHash(opts: {
  pool: string;
  vault: string;
  commitment: BytesLike;
}): Buffer {
  const commitment = Buffer.from(opts.commitment);
  if (commitment.length !== 32) throw new Error("commitment must be 32 bytes");
  return sha256(
    concat([
      Buffer.from("kleidi-deposit", "utf8"),
      addressStrkeyBytes(opts.pool),
      addressStrkeyBytes(opts.vault),
      commitment,
    ]),
  );
}

export function paymentMessage(opts: {
  networkId: BytesLike;
  vaultAddress: string;
  laneId: number;
  step: bigint | number;
  signaturePayload: BytesLike;
  nextKeyHash: BytesLike;
  intentHash: BytesLike;
}): Buffer {
  if (opts.networkId.length !== 32) throw new Error("networkId must be 32 bytes");
  const vaultBytes = addressStrkeyBytes(opts.vaultAddress);
  if (opts.signaturePayload.length !== 32) {
    throw new Error("signaturePayload must be 32 bytes");
  }
  if (opts.nextKeyHash.length !== 32) throw new Error("nextKeyHash must be 32 bytes");
  if (opts.intentHash.length !== 32) throw new Error("intentHash must be 32 bytes");

  return sha256(
    concat([
      Buffer.from(DOMAIN, "utf8"),
      opts.networkId,
      vaultBytes,
      u32be(opts.laneId),
      u64be(opts.step),
      opts.signaturePayload,
      opts.nextKeyHash,
      opts.intentHash,
    ]),
  );
}

export function ownerMessage(opts: {
  domain: string;
  networkId: BytesLike;
  vaultAddress: string;
  nonce: bigint | number;
  extra?: BytesLike;
}): Buffer {
  const parts: BytesLike[] = [
    Buffer.from(opts.domain, "utf8"),
    opts.networkId,
    addressStrkeyBytes(opts.vaultAddress),
    u64be(opts.nonce),
  ];
  if (opts.extra) parts.push(opts.extra);
  return sha256(concat(parts));
}

/** Extra bytes for a recovery proposal: one new key hash per existing lane, in lane order. */
export function recoveryExtra(newKeyHashes: BytesLike[]): Buffer {
  const vec = xdr.ScVal.scvVec(
    newKeyHashes.map((hash) => {
      if (hash.length !== 32) throw new Error("key hash must be 32 bytes");
      return nativeToScVal(Buffer.from(hash), { type: "bytes" });
    }),
  );
  return sha256(Buffer.from(vec.toXDR()));
}

/** Extra bytes for set_policy: sha256 of the contract's Policy struct XDR. */
export function policyExtra(opts: {
  recipients: string[];
  maxPayment: bigint;
  dailyLimit: bigint;
}): Buffer {
  const entry = (key: string, val: xdr.ScVal) =>
    new xdr.ScMapEntry({ key: nativeToScVal(key, { type: "symbol" }), val });
  const policy = xdr.ScVal.scvMap([
    entry("daily_limit", nativeToScVal(opts.dailyLimit, { type: "i128" })),
    entry("max_payment", nativeToScVal(opts.maxPayment, { type: "i128" })),
    entry(
      "recipients",
      xdr.ScVal.scvVec(opts.recipients.map((addr) => Address.fromString(addr).toScVal())),
    ),
  ]);
  return sha256(Buffer.from(policy.toXDR()));
}

export function signatureScVal(opts: {
  publicKey: BytesLike;
  nextKeyHash: BytesLike;
  intentHash: BytesLike;
  laneId: number;
  sig: BytesLike;
  signaturePayload: BytesLike;
}): xdr.ScVal {
  if (opts.publicKey.length !== PUBLIC_KEY_LEN) {
    throw new Error(`publicKey must be ${PUBLIC_KEY_LEN} bytes`);
  }
  if (opts.sig.length !== SIGNATURE_LEN) {
    throw new Error(`sig must be ${SIGNATURE_LEN} bytes`);
  }
  if (opts.signaturePayload.length !== 32) {
    throw new Error("signaturePayload must be 32 bytes");
  }
  // Soroban contracttype structs encode as ScMap with Symbol keys in sorted order.
  const entries = [
    ["intent_hash", nativeToScVal(Buffer.from(opts.intentHash))],
    ["lane_id", nativeToScVal(opts.laneId, { type: "u32" })],
    ["next_key_hash", nativeToScVal(Buffer.from(opts.nextKeyHash))],
    ["public_key", nativeToScVal(Buffer.from(opts.publicKey))],
    ["sig", nativeToScVal(Buffer.from(opts.sig))],
    ["signature_payload", nativeToScVal(Buffer.from(opts.signaturePayload))],
  ] as const;
  return xdr.ScVal.scvMap(
    entries.map(
      ([key, val]) =>
        new xdr.ScMapEntry({
          key: nativeToScVal(key, { type: "symbol" }),
          val,
        }),
    ),
  );
}

/** Token transfers in a transaction. The token is the contract that really emitted the event. */
export function readTransfers(
  events: xdr.ContractEvent[][],
): Array<{ token: string; from: string; to: string; amount: bigint }> {
  const transfers = [];
  for (const event of events.flat()) {
    const { topics, data } = event.body.v0;
    if (!event.contractId || topics.length < 3) continue;
    if (scValToNative(topics[0]!) !== "transfer") continue;
    const raw = scValToNative(data);
    const amount = raw && typeof raw === "object" && "amount" in raw ? raw.amount : raw;
    if (typeof amount !== "bigint") continue;
    transfers.push({
      token: StrKey.encodeContract(Buffer.from(event.contractId.value)),
      from: String(scValToNative(topics[1]!)),
      to: String(scValToNative(topics[2]!)),
      amount,
    });
  }
  return transfers;
}
