import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  authorizeEntry,
  inspectAuthEntry,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { depositIntentHash, openRpc, readTransfers, signatureScVal } from "@kleidi/encoding";
import { dataDir, projectRoot, resolveNetwork, sha256Hex } from "@kleidi/shared";
import { KleidiError, mapContractError } from "./errors.ts";
import { paidFetch, type PaidFetchOptions, type PayResult } from "./fetch.ts";
import { provePassport, type PassportProof } from "./passport.ts";

export { KleidiError, mapContractError, type KleidiErrorCode } from "./errors.ts";
export type { PaidFetchOptions, PayResult } from "./fetch.ts";
export type { PassportProof } from "./passport.ts";
export { LocalKleidi, type LocalWalletOptions } from "./local.ts";
export { LocalNetwork, usdc, xlm } from "@kleidi/shared";

export type KleidiConfig = {
  /** "testnet" (default), "futurenet", or "standalone". */
  network?: string;
  rpcUrl?: string;
  vaultAddress: string;
  token: string;
  signerUrl: string;
  signerToken: string;
  feePayerSecret: string;
  /** Fee accounts for other lanes. Lanes that share one cannot pay at the same time. */
  laneFeePayerSecrets?: Record<number, string>;
  /** Who may be paid. Read from the vault if this is left out. */
  recipients?: string[];
  /** Lanes this wallet has the keys for. All of them if this is left out. */
  lanes?: number[];
  passportAgentId?: string;
  poolAddress?: string;
  /** Fixed pool deposit in stroops. */
  poolDenomination?: string;
  passportAddress?: string;
};

type SentPayment = {
  requestId: string;
  laneId: number;
  status: string;
  txHash?: string;
  validUntilLedger?: number;
  step?: number;
  to?: string;
  signedEntryXdr?: string;
  handedOver?: boolean;
};

// Matches the 120 second transaction timeout, so an unconfirmed payment expires quickly.
const TX_TIMEOUT_SECONDS = 120;
const AUTH_VALID_LEDGERS = 30;
const MAX_LANES = 8;
// The vault renews its own storage when less than a day (17,280 ledgers) is left. Renewing costs
// more than x402 facilitators will pay, so the SDK does it earlier, in a transaction of its own.
const RENEW_BELOW_LEDGERS = 2 * 17_280;
const RENEW_TO_LEDGERS = 120_960;
/** Longest a handed over payment may stay valid, about ten minutes. It holds its lane until then. */
const MAX_HANDOVER_LEDGERS = 120;
// Any account works as the source, because the facilitator rebuilds the transaction with its own.
const NO_ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

export class Kleidi {
  private server: rpc.Server;
  private feePayer: Keypair;
  private laneFeePayers: Record<number, Keypair> = {};
  private network: ReturnType<typeof resolveNetwork>;
  private passphrase: string;
  /** Work queued in this process, by lane and by fee account. */
  private queues = new Map<string, Promise<unknown>>();
  private laneLoad: number[] = [];
  private laneIds: number[] = [];
  private lastPick: number[] = [];
  private picks = 0;

  constructor(private cfg: KleidiConfig) {
    this.network = resolveNetwork(cfg);
    this.passphrase = this.network.passphrase;
    this.server = openRpc(this.network);
    this.feePayer = Keypair.fromSecret(cfg.feePayerSecret);
    for (const [laneId, secret] of Object.entries(cfg.laneFeePayerSecrets ?? {})) {
      this.laneFeePayers[Number(laneId)] = Keypair.fromSecret(secret);
    }
  }

  private feePayerFor(laneId: number): Keypair {
    return this.laneFeePayers[laneId] ?? this.feePayer;
  }

  private async feeAccount(feePayer = this.feePayer) {
    let last: unknown;
    for (let i = 0; i < 5; i++) {
      try {
        return await this.server.getAccount(feePayer.publicKey());
      } catch (err) {
        if ((err as { code?: string }).code === "RPC_UNAVAILABLE") throw err;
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
   * Open the wallet made by `npx kleidi init`. Looks in KLEIDI_HOME or the current folder.
   * Options override the saved settings.
   */
  static async load(overrides: Partial<KleidiConfig> = {}) {
    const secrets = dataDir(projectRoot());
    const path = join(secrets, "wallet.json");
    if (!existsSync(path)) throw new KleidiError("NOT_SET_UP", `no wallet found at ${path}`);
    const state = JSON.parse(readFileSync(path, "utf8"));
    const secret = (name: string) => readFileSync(join(secrets, name), "utf8").trim();
    const laneFeePayerSecrets: Record<number, string> = {};
    for (let laneId = 1; laneId < MAX_LANES; laneId++) {
      const name = `fee-payer-${laneId}.secret`;
      if (existsSync(join(secrets, name))) laneFeePayerSecrets[laneId] = secret(name);
    }
    return new Kleidi({
      network: state.network,
      rpcUrl: state.rpcUrl,
      vaultAddress: state.vaultAddress,
      token: state.token,
      signerUrl: state.signerUrl ?? "http://127.0.0.1:8787",
      signerToken: secret("signer.token"),
      feePayerSecret: secret("fee-payer.secret"),
      laneFeePayerSecrets,
      recipients: state.recipients ?? (state.recipient ? [state.recipient] : undefined),
      lanes: state.lanes,
      passportAgentId: state.passportAgentId ?? "demo-approved",
      poolAddress: state.poolAddress,
      poolDenomination: state.poolDenomination,
      passportAddress: state.passportAddress,
      ...overrides,
    });
  }

  /** Run tasks with the same key one after another. */
  private queue<T>(key: string, task: () => Promise<T>): Promise<T> {
    const run = (this.queues.get(key) ?? Promise.resolve()).then(task);
    this.queues.set(
      key,
      run.catch(() => undefined),
    );
    return run;
  }

  private async existingLanes(): Promise<number[]> {
    if (this.laneIds.length) return this.laneIds;
    const found = await Promise.all(
      Array.from({ length: MAX_LANES }, async (_, laneId) => {
        if (this.cfg.lanes && !this.cfg.lanes.includes(laneId)) return -1;
        try {
          await this.lane(laneId);
          return laneId;
        } catch (err) {
          if (err instanceof KleidiError && err.code === "BAD_LANE") return -1;
          throw err;
        }
      }),
    );
    this.laneIds = found.filter((laneId) => laneId >= 0);
    return this.laneIds;
  }

  /** Pick the least busy lane with enough budget left today. */
  private async chooseLane(amount: bigint): Promise<number> {
    const ids = await this.existingLanes();
    if (ids.length === 1) return ids[0]!;
    const [{ pendingAll }, { sequence }, lanes] = await Promise.all([
      this.signer("/pending"),
      this.server.getLatestLedger(),
      Promise.all(ids.map(async (laneId) => ({ laneId, state: await this.lane(laneId) }))),
    ]);
    const today = Math.floor(Date.now() / 86_400_000);
    const usable = lanes.filter(({ state }) => {
      const spent = Number(state.spent_day) === today ? BigInt(state.spent) : 0n;
      return spent + amount <= BigInt(state.budget);
    });
    if (!usable.length) throw new KleidiError("LIMIT_EXCEEDED", "no lane has enough budget left today");
    const load = (laneId: number) => {
      if (this.laneLoad[laneId]) return this.laneLoad[laneId]!;
      const held: SentPayment | undefined = pendingAll.find((rec: SentPayment) => rec.laneId === laneId);
      // Held by another process or an unfinished payment. A seller can hold a lane for
      // minutes, so waiting in line on a working lane is better.
      if (!held) return 0;
      return held.handedOver && sequence <= (held.validUntilLedger ?? 0) + 2 ? 100 : 1;
    };
    const picked = (laneId: number) => this.lastPick[laneId] ?? 0;
    // Equal lanes take turns, so payments started together spread out.
    const [best] = usable
      .map(({ laneId }) => laneId)
      .sort((a, b) => load(a) - load(b) || picked(a) - picked(b) || a - b);
    this.lastPick[best!] = ++this.picks;
    return best!;
  }

  /** Hold a lane and its fee account while a payment runs. */
  private async onLane<T>(laneId: number, task: () => Promise<T>): Promise<T> {
    this.laneLoad[laneId] = (this.laneLoad[laneId] ?? 0) + 1;
    try {
      const feeAccount = this.feePayerFor(laneId).publicKey();
      return await this.queue(`lane:${laneId}`, () => this.queue(`fee:${feeAccount}`, task));
    } finally {
      this.laneLoad[laneId]! -= 1;
    }
  }

  /** Fetch a URL and pay for it if the seller asks, using x402 or @kleidi/seller. */
  fetch(url: string, opts: PaidFetchOptions): Promise<Response> {
    return paidFetch(
      {
        network: this.network.name,
        token: this.cfg.token,
        pay: (payment) => this.pay(payment),
        paidPurchase: (requestId) => this.paidPurchase(requestId),
        sign: (payer, message) => {
          const all = [this.feePayer, ...Object.values(this.laneFeePayers)];
          const account = all.find((item) => item.publicKey() === payer)!;
          return Buffer.from(account.sign(message)).toString("base64");
        },
        handOver: (payment, deliver) => this.handOver(payment, deliver),
      },
      url,
      opts,
    );
  }

  /** Find a purchase that was paid earlier, first settling one whose outcome is unknown. */
  private async paidPurchase(requestId: string) {
    const load = async () => (await this.signer(`/receipt/${encodeURIComponent(requestId)}`)).receipt;
    let rec = await load();
    if (!rec?.purchase) return null;
    if (rec.status === "submitted") {
      const { laneId } = rec;
      await this.onLane(laneId, () => this.settleLane(laneId, requestId, rec)).catch((err) => {
        if (err.code !== "ALREADY_PAID") throw err;
      });
      rec = await load();
    }
    // Not paid: start again with a fresh offer, because the old one may have run out.
    if (rec.status !== "confirmed") return null;
    const payer = this.feePayerFor(rec.laneId).publicKey();
    return { purchase: rec.purchase as string, hash: rec.txHash as string, payer };
  }

  /**
   * Record the hash, send, and wait. A payment is marked failed only when it
   * definitely did not happen. An unknown outcome stays "submitted".
   */
  private async broadcast(
    requestId: string,
    tx: { sign: (kp: Keypair) => void; hash: () => Uint8Array },
    feePayer = this.feePayer,
  ): Promise<string> {
    tx.sign(feePayer);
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
        const { state, seconds } = await this.settleWithoutHash(rec);
        if (state === "confirmed" && rec.requestId === requestId) {
          throw new KleidiError("ALREADY_PAID", "requestId already paid");
        }
        if (state === "live" && rec.requestId !== requestId && rec.handedOver) {
          throw new KleidiError("PENDING", `a seller may still take earlier payment ${rec.requestId}; retry in about ${seconds ?? 60} seconds`);
        }
        continue;
      }
      const state = await this.settle(rec);
      if (state === "confirmed" && rec.requestId === requestId) {
        throw new KleidiError("ALREADY_PAID", "requestId already paid");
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
    }).catch(() => {
      throw new KleidiError("SIGNER_OFFLINE", `no signer is answering at ${this.cfg.signerUrl}`);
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

  /** Make a passport proof. Needs the optional @kleidi/passport package. */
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

  /** Everyone the vault may pay now, read from Stellar. */
  async recipients(): Promise<string[]> {
    const { entries } = await this.server.getLedgerEntries(new Contract(this.cfg.vaultAddress).getFootprint());
    const data = entries[0]?.val;
    if (data?.type !== "contractData" || data.contractData.val.type !== "scvContractInstance") {
      throw new KleidiError("UNKNOWN", "the vault could not be read from Stellar");
    }
    const saved = data.contractData.val.instance.storage?.find((item) => [scValToNative(item.key)].flat()[0] === "Recipients");
    return saved ? scValToNative(saved.val) : [];
  }

  async check(opts: { to: string; amount: bigint; laneId?: number }) {
    const status = await this.status();
    if (status.frozen) throw new KleidiError("FROZEN", "vault is frozen");
    if (opts.amount <= 0n || opts.amount > BigInt(status.max_payment)) {
      throw new KleidiError("LIMIT_EXCEEDED", `amount must be from 1 to ${status.max_payment}`);
    }
    if (!(this.cfg.recipients ?? (await this.recipients())).includes(opts.to)) {
      throw new KleidiError("RECIPIENT_NOT_ALLOWED", `${opts.to} is not on the vault allow list`);
    }
    if (opts.amount > BigInt(status.balance)) {
      throw new KleidiError("INSUFFICIENT_BALANCE", `the vault holds only ${status.balance}`);
    }
    return { ok: true, status };
  }

  /**
   * Pay an approved recipient. Pass a requestId of your own when you may retry:
   * the same requestId is never paid twice. The least busy lane is used by default.
   */
  async pay(opts: {
    to: string;
    /** Amount in stroops. Use xlm("0.1") for XLM. */
    amount: bigint;
    requestId?: string;
    laneId?: number;
    quotedPrice?: bigint;
    requestBody?: string;
    /** Used by fetch to collect a purchase later. */
    purchase?: string;
  }): Promise<PayResult> {
    const requestId = opts.requestId ?? randomUUID();
    const existing = await this.preparePayment({ ...opts, requestId });
    // A retry must stay on its first lane, or the signer cannot rule out a double payment.
    const laneId = opts.laneId ?? existing?.laneId ?? (await this.chooseLane(opts.amount));
    return this.authorizeAndSend(this.transferCall(opts.to, opts.amount), laneId, existing, {
      requestId,
      to: opts.to,
      amount: opts.amount.toString(),
      quotedPrice: (opts.quotedPrice ?? opts.amount).toString(),
      requestHash: sha256Hex(opts.requestBody ?? requestId),
      ...(opts.purchase ? { purchase: opts.purchase } : {}),
    });
  }

  private async authorizeAndSend(
    call: { contract: string; function: string; args: xdr.ScVal[] },
    laneId: number,
    existing: SentPayment | null,
    payment: { requestId: string; to: string; amount: string; [field: string]: string },
    expectedIntentHex?: string,
  ): Promise<PayResult> {
    return this.onLane(laneId, () =>
      this.authorizeAndSendNow(call, laneId, existing, payment, expectedIntentHex),
    );
  }

  private async authorizeAndSendNow(
    call: { contract: string; function: string; args: xdr.ScVal[] },
    laneId: number,
    existing: SentPayment | null,
    payment: { requestId: string; to: string; amount: string; [field: string]: string },
    expectedIntentHex?: string,
  ): Promise<PayResult> {
    const { requestId } = payment;
    const feePayer = this.feePayerFor(laneId);
    await this.settleLane(laneId, requestId, existing);
    const { tx, step } = await this.authorize(call, laneId, payment, {
      source: () => this.feeAccount(feePayer),
      ledgers: AUTH_VALID_LEDGERS,
      expectedIntentHex,
    });
    const hash = await this.broadcast(requestId, tx, feePayer);
    return { hash, requestId, laneId, stepBefore: step, payer: feePayer.publicKey() };
  }

  /** Have the signer approve a call at the lane's current step, and check the vault accepts it. */
  private async authorize(
    call: { contract: string; function: string; args: xdr.ScVal[] },
    laneId: number,
    payment: { requestId: string; to: string; amount: string; [field: string]: string },
    opts: { source: () => Promise<Account>; ledgers: number; expectedIntentHex?: string },
  ) {
    const { requestId } = payment;
    const step = Number((await this.lane(laneId)).step);
    const build = async (auth?: xdr.SorobanAuthorizationEntry[]) =>
      new TransactionBuilder(await opts.source(), {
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
    const validUntil = sequence + opts.ledgers;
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
            if (opts.expectedIntentHex && signed.intentHashHex !== opts.expectedIntentHex) {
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
    return { tx: rpc.assembleTransaction(signedTx, enforced).build(), step };
  }

  /**
   * Sign a payment for someone else to send, such as an x402 facilitator. The lane stays
   * held until the payment is seen on chain or can no longer happen.
   */
  private async handOver<T>(
    payment: { to: string; amount: bigint; requestId: string; timeoutSeconds: number },
    deliver: (transaction: string) => Promise<{ result: T; hash?: string }>,
  ): Promise<{ result: T; hash?: string }> {
    const { requestId, to, amount } = payment;
    const existing = await this.preparePayment({ to, amount, requestId });
    const laneId = existing?.laneId ?? (await this.chooseLane(amount));
    return this.onLane(laneId, async () => {
      await this.settleLane(laneId, requestId, existing);
      // Ledgers take about 5 seconds. Facilitators refuse a signature that outlives the offer.
      const ledgers = Math.floor(payment.timeoutSeconds / 6);
      await this.renewStorage(this.feePayerFor(laneId));
      await this.recordUsedKey(laneId);
      const { tx } = await this.authorize(
        this.transferCall(to, amount),
        laneId,
        {
          requestId,
          to,
          amount: amount.toString(),
          quotedPrice: amount.toString(),
          requestHash: sha256Hex(requestId),
          handedOver: "true",
        },
        {
          source: async () => new Account(NO_ACCOUNT, "0"),
          ledgers: Math.min(Math.max(ledgers, 2), MAX_HANDOVER_LEDGERS),
        },
      );
      const { result, hash } = await deliver(tx.toXDR());
      const { pendingAll } = await this.signer("/pending");
      const rec = pendingAll.find((item: SentPayment) => item.requestId === requestId);
      // Never take the seller's word for the hash: check it used this lane's key.
      if (rec && hash && /^[0-9a-f]{64}$/i.test(hash) && (await this.sentWith(hash, rec, 8))) {
        await this.signer("/mark", { requestId, status: "confirmed", txHash: hash.toLowerCase() });
        return { result, hash };
      }
      const found = rec && (await this.settleWithoutHash(rec));
      return { result, hash: found?.hash };
    });
  }

  /** Extend the lifetime of the vault's storage and code if it is running low. */
  private async renewStorage(feePayer: Keypair, below = RENEW_BELOW_LEDGERS) {
    const instance = new Contract(this.cfg.vaultAddress).getFootprint();
    const { entries, latestLedger } = await this.server.getLedgerEntries(instance);
    const data = entries[0]?.val;
    if (data?.type !== "contractData" || data.contractData.val.type !== "scvContractInstance") return;
    const { executable } = data.contractData.val.instance;
    if (executable.type !== "contractExecutableWasm") return;
    const code = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: executable.wasmHash }));
    const found = [entries[0]!, ...(await this.server.getLedgerEntries(code)).entries];
    if (found.every((entry) => (entry.liveUntilLedgerSeq ?? 0) - latestLedger > below)) return;
    await this.maintain(feePayer, "renew the vault's storage", Operation.extendFootprintTtl({ extendTo: RENEW_TO_LEDGERS }), new SorobanDataBuilder().setReadOnly([instance, code]).build());
  }

  /**
   * Give the lane's last used key its permanent record. An ordinary payment does this itself, but
   * its rent would push an x402 payment above the fee that facilitators accept.
   */
  private async recordUsedKey(laneId: number) {
    const { used_key: used } = await this.lane(laneId);
    // Vaults made before this exists do not have the field.
    if (!used || !Buffer.from(used).some((byte) => byte !== 0)) return;
    await this.maintain(
      this.feePayerFor(laneId),
      "record the last used key",
      Operation.invokeContractFunction({ contract: this.cfg.vaultAddress, function: "record_used_key", args: [nativeToScVal(laneId, { type: "u32" })] }),
    );
  }

  /** Send a transaction that keeps the vault in order. It moves no money. */
  private async maintain(feePayer: Keypair, what: string, operation: xdr.Operation, footprint?: xdr.SorobanTransactionData) {
    const draft = new TransactionBuilder(await this.feeAccount(feePayer), { fee: BASE_FEE, networkPassphrase: this.passphrase })
      .addOperation(operation)
      .setTimeout(TX_TIMEOUT_SECONDS);
    if (footprint) draft.setSorobanData(footprint);
    const tx = await this.server.prepareTransaction(draft.build());
    tx.sign(feePayer);
    const sent = await this.server.sendTransaction(tx);
    const done = sent.status === "PENDING" ? await this.server.pollTransaction(sent.hash) : null;
    if (done?.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
      throw new KleidiError("UNKNOWN", `could not ${what}: ${done?.status ?? sent.status}`);
    }
  }

  /** Did this transaction succeed using the one-time key that signed the payment? */
  private async sentWith(hash: string, rec: SentPayment, attempts = 1): Promise<boolean> {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const tx = await this.server.getTransaction(hash);
      if (tx.status === rpc.Api.GetTransactionStatus.FAILED) return false;
      if (tx.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        const parsed = TransactionBuilder.fromXDR(tx.envelopeXdr.toXDR("base64"), this.passphrase);
        const inner = "innerTransaction" in parsed ? parsed.innerTransaction : parsed;
        const used = (inner.operations[0] as { auth?: xdr.SorobanAuthorizationEntry[] }).auth ?? [];
        const key = signingKeys(entriesFrom(rec.signedEntryXdr))[0];
        return key !== undefined && signingKeys(used).includes(key);
      }
      if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
    }
    return false;
  }

  /** Settle a signed payment whose transaction hash we were never told. */
  private async settleWithoutHash(
    rec: SentPayment,
  ): Promise<{ state: "confirmed" | "failed" | "live"; hash?: string; seconds?: number }> {
    if (rec.step === undefined || !rec.validUntilLedger) return { state: "live" };
    // Read the ledger first, so an unchanged step afterwards proves the payment expired unused.
    const { sequence } = await this.server.getLatestLedger();
    const expired = sequence > rec.validUntilLedger + 2;
    if (Number((await this.lane(rec.laneId)).step) > rec.step) {
      const hash = await this.findPayment(rec);
      if (hash) {
        await this.signer("/mark", { requestId: rec.requestId, status: "confirmed", txHash: hash });
        return { state: "confirmed", hash };
      }
    }
    if (!expired) return { state: "live", seconds: (rec.validUntilLedger + 3 - sequence) * 6 };
    // If the step moved but no payment was found, the signer still refuses to pay this id again.
    await this.signer("/mark", { requestId: rec.requestId, status: "failed" });
    return { state: "failed" };
  }

  private async findPayment(rec: SentPayment): Promise<string | undefined> {
    const topic = [
      nativeToScVal("transfer", { type: "symbol" }),
      Address.fromString(this.cfg.vaultAddress).toScVal(),
      Address.fromString(rec.to!).toScVal(),
    ].map((item) => item.toXDR("base64"));
    const { events } = await this.server.getEvents({
      startLedger: Math.max(1, rec.validUntilLedger! - MAX_HANDOVER_LEDGERS),
      // Stellar assets add their name as a fourth topic. Other tokens do not.
      filters: [{ type: "contract", contractIds: [this.cfg.token], topics: [topic, [...topic, "*"]] }],
      limit: 1000,
    });
    for (const { txHash } of events.reverse()) {
      if (await this.sentWith(txHash, rec)) return txHash;
    }
    return undefined;
  }

  private transferCall(to: string, amount: bigint) {
    return {
      contract: this.cfg.token,
      function: "transfer",
      args: [
        Address.fromString(this.cfg.vaultAddress).toScVal(),
        Address.fromString(to).toScVal(),
        nativeToScVal(amount, { type: "i128" }),
      ],
    };
  }

  /** Checks shared by every payment. Returns the earlier attempt, if there was one. */
  private async preparePayment(opts: { to: string; amount: bigint; requestId: string; laneId?: number }) {
    const existing = await this.receipt(opts.requestId);
    if (existing?.status === "confirmed") {
      throw new KleidiError("ALREADY_PAID", "requestId already paid");
    }
    await this.check(opts);
    if (this.cfg.poolAddress && opts.to === this.cfg.poolAddress) {
      throw new KleidiError("RECIPIENT_NOT_ALLOWED", "pool deposits must use depositPool");
    }
    return existing;
  }

  async depositPool(opts: { commitment: string; requestId: string; laneId?: number }) {
    if (!this.cfg.poolAddress) throw new KleidiError("UNKNOWN", "wallet has no pool address");
    const existing = await this.receipt(opts.requestId);
    if (existing?.status === "confirmed") {
      throw new KleidiError("ALREADY_PAID", "requestId already paid");
    }
    const amount = BigInt(this.cfg.poolDenomination ?? 1_000_000);
    await this.check({ to: this.cfg.poolAddress, amount, laneId: opts.laneId });
    const laneId = opts.laneId ?? existing?.laneId ?? (await this.chooseLane(amount));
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
      return readTransfers(tx.events.contractEventsXdr).some(
        (item) =>
          item.token === this.cfg.token &&
          item.from === this.cfg.vaultAddress &&
          item.to === to &&
          item.amount >= amount,
      );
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

  /** Every lane, with its next one-time key and today's budget. */
  async lanes() {
    const ids = await this.existingLanes();
    return Promise.all(
      ids.map(async (laneId) => {
        const lane = await this.lane(laneId);
        return {
          laneId,
          step: Number(lane.step),
          keyHash: hexBytes(lane.key_hash) as string,
          budget: BigInt(lane.budget),
          spentToday: Number(lane.spent_day) === Math.floor(Date.now() / 86_400_000) ? BigInt(lane.spent) : 0n,
        };
      }),
    );
  }

  /** What the vault counts against its daily limit right now. */
  async spentLastDay(): Promise<bigint> {
    const tx = new TransactionBuilder(await this.feeAccount(), {
      fee: BASE_FEE,
      networkPassphrase: this.passphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: this.cfg.vaultAddress,
          function: "rolling_spend_view",
          args: [],
        }),
      )
      .setTimeout(60)
      .build();
    const sim = await this.server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.retval) {
      throw mapContractError(String((sim as any).error ?? "spending lookup failed"));
    }
    return BigInt(scValToNative(sim.result.retval));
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
      if (pending.handedOver) {
        // The seller sends this one. Paying it here would buy something nobody will deliver.
        const { state, hash } = await this.settleWithoutHash(pending);
        results.push({
          recovered: state === "confirmed",
          ...(state === "confirmed" ? { alreadyOnChain: true, hash } : {}),
          ...(state === "live" ? { stillInFlight: true } : {}),
          ...(state === "failed" ? { expiredUnpaid: true } : {}),
          requestId,
        });
        continue;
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
    laneId: number;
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
    const feePayer = this.feePayerFor(pending.laneId);
    const tx = new TransactionBuilder(await this.feeAccount(feePayer), {
      fee: BASE_FEE,
      networkPassphrase: this.passphrase,
    })
      .addOperation(Operation.invokeContractFunction(invoke))
      .setTimeout(TX_TIMEOUT_SECONDS)
      .build();
    const enforced = await this.server.simulateTransaction(tx, undefined, "enforce");
    if (!rpc.Api.isSimulationSuccess(enforced)) return null;
    return this.broadcast(pending.requestId, rpc.assembleTransaction(tx, enforced).build(), feePayer);
  }
}

function entriesFrom(saved = ""): xdr.SorobanAuthorizationEntry[] {
  return saved
    .split(",")
    .filter(Boolean)
    .map((item) => xdr.SorobanAuthorizationEntry.fromXDR(item, "base64"));
}

/** The one-time public keys that signed these entries. */
function signingKeys(entries: xdr.SorobanAuthorizationEntry[]): string[] {
  return entries.flatMap((entry) => {
    const { credentials } = entry;
    const signed =
      credentials.type === "sorobanCredentialsAddress"
        ? credentials.address
        : credentials.type === "sorobanCredentialsAddressV2"
          ? credentials.addressV2
          : null;
    if (!signed) return [];
    const key = (scValToNative(signed.signature) as { public_key?: Uint8Array } | null)?.public_key;
    return key ? [Buffer.from(key).toString("hex")] : [];
  });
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
