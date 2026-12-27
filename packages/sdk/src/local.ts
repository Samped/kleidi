/**
 * A pretend wallet for tests and development. It needs no signer, vault, or network.
 * It copies the vault's main policy rules but does not run the contract, so test on
 * testnet before relying on a change.
 */
import { randomUUID } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import { LOCAL_TOKEN, LocalNetwork, xlm } from "@kleidi/shared";
import { KleidiError } from "./errors.ts";
import { paidFetch, type PaidFetchOptions, type PayResult } from "./fetch.ts";

export type LocalWalletOptions = {
  /** Addresses the wallet may pay. Any text works, for example "shop". */
  recipients: string[];
  /** Share one network between the wallet and a local seller. */
  network?: LocalNetwork;
  balance?: bigint;
  maxPayment?: bigint;
  dailyLimit?: bigint;
};

const DAY_MS = 86_400_000;

type LocalReceipt = {
  requestId: string;
  to: string;
  amount: string;
  status: "confirmed";
  txHash: string;
  chainVerified: true;
  purchase?: string;
};

export class LocalKleidi {
  readonly network: LocalNetwork;
  private account = Keypair.random();
  private balance: bigint;
  private step = 0;
  private frozen = false;
  private spends: Array<{ time: number; amount: bigint }> = [];
  private receipts = new Map<string, LocalReceipt>();

  constructor(private opts: LocalWalletOptions) {
    this.network = opts.network ?? new LocalNetwork();
    this.balance = opts.balance ?? xlm("1000");
  }

  /** Test how your agent handles a frozen vault. */
  setFrozen(frozen: boolean) {
    this.frozen = frozen;
  }

  async status() {
    return {
      frozen: this.frozen,
      token: LOCAL_TOKEN,
      max_payment: this.opts.maxPayment ?? xlm("5"),
      daily_limit: this.opts.dailyLimit ?? xlm("20"),
      lane0_step: BigInt(this.step),
      balance: this.balance.toString(),
    };
  }

  async check(opts: { to: string; amount: bigint }) {
    const status = await this.status();
    if (status.frozen) throw new KleidiError("FROZEN", "vault is frozen");
    if (!this.opts.recipients.includes(opts.to)) {
      throw new KleidiError("RECIPIENT_NOT_ALLOWED", "recipient is not on the vault allow list");
    }
    if (opts.amount <= 0n || opts.amount > status.max_payment) {
      throw new KleidiError("LIMIT_EXCEEDED", `amount must be from 1 to ${status.max_payment}`);
    }
    const since = Date.now() - DAY_MS;
    const spent = this.spends.filter((s) => s.time > since).reduce((sum, s) => sum + s.amount, 0n);
    if (spent + opts.amount > status.daily_limit) {
      throw new KleidiError("DAILY_LIMIT_EXCEEDED", "payment would exceed the daily limit");
    }
    if (opts.amount > this.balance) {
      throw new KleidiError("INSUFFICIENT_BALANCE", "the vault balance is too low");
    }
    return { ok: true, status };
  }

  async pay(opts: {
    to: string;
    amount: bigint;
    requestId?: string;
    /** Used by fetch to collect a purchase later. */
    purchase?: string;
  }): Promise<PayResult> {
    const requestId = opts.requestId ?? randomUUID();
    await this.check(opts);
    if (this.receipts.has(requestId)) throw new KleidiError("ALREADY_PAID", "requestId already paid");
    const payer = this.account.publicKey();
    const hash = this.network.record(payer, {
      token: LOCAL_TOKEN,
      from: "local-vault",
      to: opts.to,
      amount: opts.amount,
    });
    this.balance -= opts.amount;
    this.spends.push({ time: Date.now(), amount: opts.amount });
    this.receipts.set(requestId, {
      requestId,
      to: opts.to,
      amount: opts.amount.toString(),
      status: "confirmed",
      txHash: hash,
      chainVerified: true,
      purchase: opts.purchase,
    });
    return { hash, requestId, laneId: 0, stepBefore: this.step++, payer };
  }

  async receipt(requestId: string): Promise<LocalReceipt | null> {
    return this.receipts.get(requestId) ?? null;
  }

  fetch(url: string, opts: PaidFetchOptions): Promise<Response> {
    return paidFetch(
      {
        network: "local",
        token: LOCAL_TOKEN,
        pay: (payment) => this.pay(payment),
        paidPurchase: async (requestId) => {
          const rec = this.receipts.get(requestId);
          return rec?.purchase
            ? { purchase: rec.purchase, hash: rec.txHash, payer: this.account.publicKey() }
            : null;
        },
        retryMs: [50, 100, 200],
        sign: (_payer, message) => Buffer.from(this.account.sign(message)).toString("base64"),
      },
      url,
      opts,
    );
  }
}
