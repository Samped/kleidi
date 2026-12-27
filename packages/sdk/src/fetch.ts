import { PAYMENT_HEADERS, claimMessage, sha256Hex, type PaymentChallenge } from "@kleidi/shared";
import { KleidiError } from "./errors.ts";
import { payX402, readPaymentRequired } from "./x402.ts";

export type PaidFetchOptions = {
  /** The most this request may cost, in the smallest unit of the wallet's token. */
  maxPrice: bigint;
  /** Refuse to pay anyone else. The vault's allow list always applies as well. */
  recipient?: string;
  /** Passed to fetch. A body must be reusable, so use a string or bytes, not a stream. */
  init?: RequestInit;
  /**
   * Your own id for an x402 purchase. Reuse it when you retry, so it is never paid twice.
   * Sellers using @kleidi/seller issue an id themselves.
   */
  requestId?: string;
};

export type PayResult = {
  hash: string;
  requestId: string;
  laneId: number;
  stepBefore: number;
  /** Account that sent the transaction. */
  payer: string;
};

export type Payer = {
  network: string;
  token: string;
  pay(opts: { to: string; amount: bigint; requestId: string }): Promise<PayResult>;
  sign(payer: string, message: Buffer): string;
  /** Sign a payment that someone else sends. The callback gets the transaction to hand over. */
  handOver?<T>(
    payment: { to: string; amount: bigint; requestId: string; timeoutSeconds: number },
    deliver: (transaction: string) => Promise<{ result: T; hash?: string }>,
  ): Promise<{ result: T; hash?: string }>;
};

/** Fetch a URL and pay once if it answers 402, using x402 or a challenge from @kleidi/seller. */
export async function paidFetch(payer: Payer, url: string, opts: PaidFetchOptions): Promise<Response> {
  const first = await fetch(url, opts.init);
  if (first.status !== 402) return first;
  const ask = (await first.json().catch(() => null)) as PaymentChallenge | null;
  // Some sellers offer both. The Kleidi way needs no facilitator, so it has less to go wrong.
  const terms = readPaymentRequired(first);
  if (terms && !ask?.challenge) return payX402(payer, url, opts, terms);
  if (!ask?.challenge || !/^\d+$/.test(ask.amount ?? "") || !ask.recipient) {
    throw new KleidiError("PAYMENT_NOT_ACCEPTED", "the 402 response uses neither x402 version 2 nor @kleidi/seller");
  }
  if (ask.network !== payer.network || ask.token !== payer.token) {
    throw new KleidiError(
      "PAYMENT_NOT_ACCEPTED",
      `the seller wants ${ask.token} on ${ask.network}; this wallet pays ${payer.token} on ${payer.network}`,
    );
  }
  const amount = BigInt(ask.amount);
  if (amount > opts.maxPrice) {
    throw new KleidiError("PRICE_TOO_HIGH", `the price is ${amount}, above maxPrice ${opts.maxPrice}`);
  }
  if (opts.recipient && ask.recipient !== opts.recipient) {
    throw new KleidiError("RECIPIENT_NOT_ALLOWED", `the seller asked to pay ${ask.recipient}`);
  }
  const requestId = `fetch-${sha256Hex(ask.challenge)}`;
  const paid = await payer.pay({ to: ask.recipient, amount, requestId });
  const headers = new Headers(opts.init?.headers);
  headers.set(PAYMENT_HEADERS.challenge, ask.challenge);
  headers.set(PAYMENT_HEADERS.transaction, paid.hash);
  headers.set(PAYMENT_HEADERS.signature, payer.sign(paid.payer, claimMessage(ask.challenge, paid.hash)));
  const served = await fetch(url, { ...opts.init, headers });
  if (served.status === 402 || served.status === 409) {
    const reason = ((await served.json().catch(() => null)) as { error?: string } | null)?.error;
    throw new KleidiError(
      "PAYMENT_NOT_ACCEPTED",
      `paid in ${paid.hash}, but the seller refused it: ${reason ?? served.status}`,
    );
  }
  return served;
}
