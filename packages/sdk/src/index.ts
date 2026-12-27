import {
  Address,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  authorizeEntry,
  inspectAuthEntry,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { depositIntentHash, signatureScVal } from "../../encoding/src/index.ts";
import { provePassport, type PassportProof } from "../../passport/src/index.ts";
import { sha256Hex } from "../../shared/src/index.ts";
import { KleidiError, mapContractError } from "./errors.ts";

export { KleidiError } from "./errors.ts";

export type KleidiConfig = {
  network?: "testnet";
  rpcUrl?: string;
  vaultAddress: string;
  token: string;
  signerUrl: string;
  signerToken: string;
  feePayerSecret: string;
  recipients?: string[];
  passportAgentId?: string;
  poolAddress?: string;
  passportAddress?: string;
};

type SentPayment = {
  requestId: string;
  laneId: number;
  status: string;
  txHash?: string;
  validUntilLedger?: number;
};

// Matches the 120 second transaction timeout, so an unconfirmed payment expires quickly.
const TX_TIMEOUT_SECONDS = 120;
const AUTH_VALID_LEDGERS = 30;

export class Kleidi {
  private server: rpc.Server;
  private feePayer: Keypair;
  private passphrase = Networks.TESTNET;

  constructor(private cfg: KleidiConfig) {
    this.server = new rpc.Server(cfg.rpcUrl ?? "https://soroban-testnet.stellar.org");
    this.feePayer = Keypair.fromSecret(cfg.feePayerSecret);
  }

  private async feeAccount() {
    let last: unknown;
    for (let i = 0; i < 5; i++) {
      try {
        return await this.server.getAccount(this.feePayer.publicKey());
      } catch (err) {
        last = err;
        await new Promise((r) => setTimeout(r, 500 * (i + 1)));
      }
    }
    throw last;
  }

  static async create(cfg: KleidiConfig) {
    return new Kleidi(cfg);
  }

  /**
   * Record the hash, send, and wait. A payment is marked failed only when it
   * definitely did not happen. An unknown outcome stays "submitted".
   */
  private async broadcast(
    requestId: string,
    tx: { sign: (kp: Keypair) => void; hash: () => Uint8Array },
  ): Promise<string> {
    tx.sign(this.feePayer);
    const hash = Buffer.from(tx.hash()).toString("hex");
    await this.signer("/mark", { requestId, status: "submitted", txHash: hash });
    let last = "UNKNOWN";
    let accepted = false;
    for (let i = 0; i < 5; i++) {
      const sent = await this.server.sendTransaction(tx as any);
      last = sent.status;
      accepted = last === "PENDING" || last === "DUPLICATE";
      if (accepted || last !== "TRY_AGAIN_LATER") break;
      await new Promise((resolve) => setTimeout(resolve, 500 * (i + 1)));
    }
    if (!accepted) {
      await this.signer("/mark", { requestId, status: "failed" });
      throw new Error(`send failed: ${last}`);
    }
    const polled = await this.server.pollTransaction(hash);
    if (polled.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      await this.signer("/mark", { requestId, status: "confirmed", txHash: hash });
      return hash;
    }
    if (polled.status === rpc.Api.GetTransactionStatus.FAILED) {
      await this.signer("/mark", { requestId, status: "failed" });
      throw mapContractError(JSON.stringify(polled));
    }
    throw new KleidiError("PENDING", `payment ${hash} was sent but is not confirmed yet`);
  }

  /** Look up a sent payment. "live" means it could still land. */
  private async settle(rec: SentPayment): Promise<"confirmed" | "failed" | "expired" | "live"> {
    const mark = (status: string) =>
      this.signer("/mark", { requestId: rec.requestId, status, txHash: rec.txHash });
    const tx = await this.server.getTransaction(rec.txHash!);
    if (tx.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      await mark("confirmed");
      return "confirmed";
    }
    if (tx.status === rpc.Api.GetTransactionStatus.FAILED) {
      await mark("failed");
      return "failed";
    }
    if (rec.validUntilLedger && tx.latestLedger <= rec.validUntilLedger) return "live";
    await mark("failed");
    return "expired";
  }

  /** Resolve earlier payments that would conflict with a new one on this lane. */
  private async settleLane(laneId: number, requestId: string, existing: SentPayment | null) {
    const { pendingAll } = await this.signer("/pending");
    const earlier: SentPayment[] = pendingAll.filter((rec: SentPayment) => rec.laneId === laneId);
    if (existing && !earlier.some((rec) => rec.requestId === requestId)) earlier.push(existing);
    for (const rec of earlier) {
      if (rec.status !== "submitted") continue;
      if (!rec.txHash) {
        // Signed but never sent. Release the lane once the signature has expired.
        if (rec.requestId === requestId || !rec.validUntilLedger) continue;
        const { sequence } = await this.server.getLatestLedger();
        if (sequence > rec.validUntilLedger) {
          await this.signer("/mark", { requestId: rec.requestId, status: "failed" });
        }
        continue;
      }
      const state = await this.settle(rec);
      if (state === "confirmed" && rec.requestId === requestId) {
        throw new KleidiError("PENDING", "requestId already paid");
      }
      if (state === "live") {
        throw new KleidiError("PENDING", `payment ${rec.txHash} is still in flight; retry in a few minutes`);
      }
    }
  }

  private async signer(path: string, body?: unknown) {
    const res = await fetch(`${this.cfg.signerUrl}${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        authorization: `Bearer ${this.cfg.signerToken}`,
        "content-type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    if (!res.ok) {
      throw new KleidiError(data.code ?? "UNKNOWN", data.error ?? "signer error");
    }
    return data;
  }

  async status() {
    const tx = new TransactionBuilder(await this.feeAccount(), {
      fee: BASE_FEE,
      networkPassphrase: this.passphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: this.cfg.vaultAddress,
          function: "status",
          args: [],
        }),
      )
      .setTimeout(60)
      .build();
    const sim = await this.server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.retval) {
      throw mapContractError(String((sim as any).error ?? "status failed"));
    }
    const native = scValToNative(sim.result.retval);
    const balance = await this.tokenBalance(this.cfg.vaultAddress);
    return { ...native, lane0_key_hash: hexBytes(native.lane0_key_hash), balance: balance.toString() };
  }

  async tokenBalance(holder: string): Promise<bigint> {
    const tx = new TransactionBuilder(await this.feeAccount(), {
      fee: BASE_FEE,
      networkPassphrase: this.passphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: this.cfg.token,
          function: "balance",
          args: [Address.fromString(holder).toScVal()],
        }),
      )
      .setTimeout(60)
      .build();
    const sim = await this.server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.retval) {
      throw new Error(`balance failed: ${(sim as any).error}`);
    }
    return BigInt(scValToNative(sim.result.retval));
  }

  async prove(
    policy: string,
    binding: { provider: string; requestId: string },
  ): Promise<PassportProof> {
    if (!this.cfg.passportAgentId) {
      throw new KleidiError("UNKNOWN", "wallet has no passport agent id");
    }
    try {
      return await provePassport({
        agentId: this.cfg.passportAgentId,
        policy,
        provider: binding.provider,
        requestId: binding.requestId,
      });
    } catch (err) {
      throw new KleidiError("UNKNOWN", err instanceof Error ? err.message : String(err));
    }
  }

  async check(opts: { to: string; amount: bigint; laneId?: number }) {
    const status = await this.status();
    if (status.frozen) throw new KleidiError("FROZEN", "vault is frozen");
    if (opts.amount <= 0n || opts.amount > BigInt(status.max_payment)) {
      throw new KleidiError("LIMIT_EXCEEDED", "amount exceeds max_payment");
    }
    if (this.cfg.recipients && !this.cfg.recipients.includes(opts.to)) {
      throw new KleidiError("RECIPIENT_NOT_ALLOWED", "recipient is not on the vault allow list");
    }
    return { ok: true, status };
  }

  async pay(opts: {
    to: string;
    amount: bigint;
    requestId: string;
    laneId?: number;
    quotedPrice?: bigint;
    requestBody?: string;
  }) {
    const existing = await this.receipt(opts.requestId);
    if (existing?.status === "confirmed") {
      throw new KleidiError("PENDING", "requestId already paid");
    }
    await this.check(opts);
    if (this.cfg.poolAddress && opts.to === this.cfg.poolAddress) {
      throw new KleidiError("RECIPIENT_NOT_ALLOWED", "pool deposits must use depositPool");
    }
    const laneId = opts.laneId ?? 0;
    const call = {
      contract: this.cfg.token,
      function: "transfer",
      args: [
        Address.fromString(this.cfg.vaultAddress).toScVal(),
        Address.fromString(opts.to).toScVal(),
        nativeToScVal(opts.amount, { type: "i128" }),
      ],
    };
    return this.authorizeAndSend(call, laneId, existing, {
      requestId: opts.requestId,
      to: opts.to,
      amount: opts.amount.toString(),
      quotedPrice: (opts.quotedPrice ?? opts.amount).toString(),
      requestHash: sha256Hex(opts.requestBody ?? opts.requestId),
    });
  }

  private async authorizeAndSend(
    call: { contract: string; function: string; args: xdr.ScVal[] },
    laneId: number,
    existing: SentPayment | null,
    payment: { requestId: string; to: string; amount: string; [field: string]: string },
    expectedIntentHex?: string,
  ) {
    const { requestId } = payment;
    await this.settleLane(laneId, requestId, existing);
    const step = Number((await this.lane(laneId)).step);
    const build = async (auth?: xdr.SorobanAuthorizationEntry[]) =>
      new TransactionBuilder(await this.feeAccount(), {
        fee: BASE_FEE,
        networkPassphrase: this.passphrase,
      })
        .addOperation(Operation.invokeContractFunction(auth ? { ...call, auth } : call))
        .setTimeout(TX_TIMEOUT_SECONDS)
        .build();

    const recorded = await this.server.simulateTransaction(await build());
    if (!rpc.Api.isSimulationSuccess(recorded)) {
      throw mapContractError(JSON.stringify(recorded));
    }
    const { sequence } = await this.server.getLatestLedger();
    const validUntil = sequence + AUTH_VALID_LEDGERS;
    const auth = await Promise.all(
      recorded.result!.auth.map(async (entry) => {
        if (inspectAuthEntry(entry).address !== this.cfg.vaultAddress) return entry;
        return authorizeEntry(
          entry,
          async (_preimage, payload) => {
            const signed = await this.signer("/sign-payment", {
              ...payment,
              laneId,
              step,
              signaturePayloadHex: Buffer.from(payload).toString("hex"),
              token: this.cfg.token,
            });
            if (expectedIntentHex && signed.intentHashHex !== expectedIntentHex) {
              throw new KleidiError("UNKNOWN", "signer deposit intent mismatch");
            }
            return {
              signatureScVal: signatureScVal({
                publicKey: Buffer.from(signed.publicKeyHex, "hex"),
                nextKeyHash: Buffer.from(signed.nextKeyHashHex, "hex"),
                intentHash: Buffer.from(signed.intentHashHex, "hex"),
                laneId,
                sig: Buffer.from(signed.signatureHex, "hex"),
                signaturePayload: Buffer.from(payload),
              }),
            };
          },
          validUntil,
          this.passphrase,
        );
      }),
    );

    const signedTx = await build(auth);
    await this.signer("/save-entry", {
      requestId,
      signedEntryXdr: auth.map((entry) => entry.toXDR("base64")),
      validUntilLedger: validUntil,
    });
    const enforced = await this.server.simulateTransaction(signedTx, undefined, "enforce");
    if (!rpc.Api.isSimulationSuccess(enforced)) {
      await this.signer("/mark", { requestId, status: "failed" });
      throw mapContractError(JSON.stringify(enforced));
    }
    const tx = rpc.assembleTransaction(signedTx, enforced).build();
    const hash = await this.broadcast(requestId, tx);
    return { hash, stepBefore: step };
  }

  async depositPool(opts: { commitment: string; requestId: string; laneId?: number }) {
    if (!this.cfg.poolAddress) throw new KleidiError("UNKNOWN", "wallet has no pool address");
    const existing = await this.receipt(opts.requestId);
    if (existing?.status === "confirmed") {
      throw new KleidiError("PENDING", "requestId already paid");
    }
    const amount = 1_000_000n;
    await this.check({ to: this.cfg.poolAddress, amount, laneId: opts.laneId });
    const laneId = opts.laneId ?? 0;
    const commitment = Buffer.from(opts.commitment.replace(/^0x/, ""), "hex");
    if (commitment.length !== 32) throw new KleidiError("UNKNOWN", "commitment must be 32 bytes");

    const call = {
      contract: this.cfg.poolAddress,
      function: "deposit",
      args: [
        Address.fromString(this.cfg.vaultAddress).toScVal(),
        nativeToScVal(commitment, { type: "bytes" }),
      ],
    };
    const intent = depositIntentHash({
      pool: this.cfg.poolAddress,
      vault: this.cfg.vaultAddress,
      commitment,
    });
    return this.authorizeAndSend(
      call,
      laneId,
      existing,
      {
        requestId: opts.requestId,
        to: this.cfg.poolAddress,
        amount: amount.toString(),
        commitmentHex: commitment.toString("hex"),
      },
      intent.toString("hex"),
    );
  }

  async paymentOnChain(txHash: string, to: string, amount: bigint) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const tx = await this.server.getTransaction(txHash);
      if (tx.status === rpc.Api.GetTransactionStatus.NOT_FOUND) {
        await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
        continue;
      }
      if (tx.status !== rpc.Api.GetTransactionStatus.SUCCESS) return false;
      const events = tx.events?.contractEventsXdr ?? [];
      for (const group of events) {
        for (const event of group) {
          const body = event.body.v0;
          const topics = body.topics ?? [];
          if (topics.length < 3) continue;
          const name = String(scValToNative(topics[0]!));
          if (name !== "transfer") continue;
          const from = String(scValToNative(topics[1]!));
          const dest = String(scValToNative(topics[2]!));
          const raw = scValToNative(body.data);
          const paid = BigInt(typeof raw === "object" && raw && "amount" in raw ? raw.amount : raw);
          if (from === this.cfg.vaultAddress && dest === to && paid >= amount) return true;
        }
      }
      return false;
    }
    return false;
  }

  async lane(laneId: number) {
    const tx = new TransactionBuilder(await this.feeAccount(), {
      fee: BASE_FEE,
      networkPassphrase: this.passphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: this.cfg.vaultAddress,
          function: "lane",
          args: [nativeToScVal(laneId, { type: "u32" })],
        }),
      )
      .setTimeout(60)
      .build();
    const sim = await this.server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.retval) {
      throw mapContractError(String((sim as any).error ?? "lane failed"));
    }
    return scValToNative(sim.result.retval);
  }

  async receipt(requestId: string) {
    const data = await this.signer(`/receipt/${encodeURIComponent(requestId)}`);
    const receipt = data.receipt;
    if (!receipt) return receipt;
    if (receipt.status === "confirmed" && receipt.txHash) {
      receipt.chainVerified = await this.paymentOnChain(
        receipt.txHash,
        receipt.to,
        BigInt(receipt.amount),
      );
    } else {
      receipt.chainVerified = false;
    }
    return receipt;
  }

  async recoverPending() {
    const pendingState = await this.signer("/pending");
    const pendingList = pendingState.pendingAll?.length
      ? pendingState.pendingAll
      : pendingState.pending
        ? [pendingState.pending]
        : [];
    if (!pendingList.length) return { recovered: false };
    const results: Array<Record<string, unknown>> = [];
    for (const pending of pendingList) {
      const requestId = pending.requestId;
      if (pending.txHash) {
        await this.server.pollTransaction(pending.txHash);
        const state = await this.settle(pending);
        if (state === "confirmed") {
          results.push({ recovered: true, alreadyOnChain: true, hash: pending.txHash, requestId });
          continue;
        }
        if (state === "live") {
          results.push({ recovered: false, stillInFlight: true, hash: pending.txHash, requestId });
          continue;
        }
        if (state === "failed") {
          results.push({ recovered: false, failedOnChain: true, hash: pending.txHash, requestId });
          continue;
        }
      }
      const lane = await this.lane(pending.laneId);
      if (pending.step === Number(lane.step)) {
        if (pending.signedEntryXdr && !pending.txHash) {
          const hash = await this.resubmit(pending);
          if (hash) {
            results.push({ recovered: true, resubmittedSavedEntry: true, hash, requestId });
            continue;
          }
          // The saved entry expired or was rejected; sign the same intent again.
        }
        const paid = pending.commitmentHex
          ? await this.depositPool({
              commitment: pending.commitmentHex,
              requestId: pending.requestId,
              laneId: pending.laneId,
            })
          : await this.pay({
              to: pending.to,
              amount: BigInt(pending.amount),
              requestId: pending.requestId,
              laneId: pending.laneId,
            });
        results.push({ recovered: true, resigned: true, hash: paid.hash, requestId: pending.requestId });
      } else {
        await this.signer("/mark", { requestId: pending.requestId, status: "failed" });
        results.push({ recovered: false, unmatchedStep: true, requestId: pending.requestId });
      }
    }
    return { recovered: results.some((item) => item.recovered), results };
  }

  private async resubmit(pending: {
    requestId: string;
    to: string;
    amount: string;
    signedEntryXdr: string;
    commitmentHex?: string;
  }) {
    const auth = pending.signedEntryXdr
      .split(",")
      .filter(Boolean)
      .map((xdrValue) => xdr.SorobanAuthorizationEntry.fromXDR(xdrValue, "base64"));
    const invoke = pending.commitmentHex
      ? {
          contract: pending.to,
          function: "deposit",
          args: [
            Address.fromString(this.cfg.vaultAddress).toScVal(),
            nativeToScVal(Buffer.from(pending.commitmentHex, "hex"), { type: "bytes" }),
          ],
          auth,
        }
      : {
          contract: this.cfg.token,
          function: "transfer",
          args: [
            Address.fromString(this.cfg.vaultAddress).toScVal(),
            Address.fromString(pending.to).toScVal(),
            nativeToScVal(BigInt(pending.amount), { type: "i128" }),
          ],
          auth,
        };
    const tx = new TransactionBuilder(await this.feeAccount(), {
      fee: BASE_FEE,
      networkPassphrase: this.passphrase,
    })
      .addOperation(Operation.invokeContractFunction(invoke))
      .setTimeout(TX_TIMEOUT_SECONDS)
      .build();
    const enforced = await this.server.simulateTransaction(tx, undefined, "enforce");
    if (!rpc.Api.isSimulationSuccess(enforced)) return null;
    return this.broadcast(pending.requestId, rpc.assembleTransaction(tx, enforced).build());
  }
}

function hexBytes(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array) return Buffer.from(value).toString("hex");
  if (value && typeof value === "object") {
    const bytes = Object.values(value as Record<string, number>);
    if (bytes.length === 32) return Buffer.from(bytes).toString("hex");
  }
  return String(value ?? "");
}
