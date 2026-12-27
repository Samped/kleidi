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
   * Your own id for this purchase. Reuse it when you retry, so it is never paid twice.
   * If a @kleidi/seller purchase was paid but not delivered, the same id collects it.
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
  pay(opts: { to: string; amount: bigint; requestId: string; purchase: string }): Promise<PayResult>;
  /** An earlier purchase with this id that is paid, or null if there is nothing to collect. */
  paidPurchase(requestId: string): Promise<{ purchase: string; hash: string; payer: string } | null>;
  /** Waits between attempts to collect a paid purchase. */
  retryMs?: number[];
  sign(payer: string, message: Buffer): string;
  /** Sign a payment that someone else sends. The callback gets the transaction to hand over. */
  handOver?<T>(
    payment: { to: string; amount: bigint; requestId: string; timeoutSeconds: number },
    deliver: (transaction: string) => Promise<{ result: T; hash?: string }>,
  ): Promise<{ result: T; hash?: string }>;
};

/** Kept with the payment, so it can be collected even if this process stops. */
type Purchase = { url: string; method: string; challenge: string };

/** About a minute in all, enough for a restart or a short network problem. */
const RETRY_MS = [1000, 3000, 6000, 12_000, 20_000];

/** Fetch a URL and pay once if it answers 402, using x402 or a challenge from @kleidi/seller. */
export async function paidFetch(payer: Payer, url: string, opts: PaidFetchOptions): Promise<Response> {
  const method = (opts.init?.method ?? "GET").toUpperCase();
  const earlier = opts.requestId ? await payer.paidPurchase(opts.requestId) : null;
  if (earlier) {
    const purchase: Purchase = JSON.parse(earlier.purchase);
    if (purchase.url !== url || purchase.method !== method) {
      throw new KleidiError("ALREADY_PAID", `requestId already paid for ${purchase.method} ${purchase.url}`);
    }
    return collect(payer, url, opts, { ...earlier, requestId: opts.requestId!, challenge: purchase.challenge });
  }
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
  const requestId = opts.requestId ?? `fetch-${sha256Hex(ask.challenge)}`;
  const purchase: Purchase = { url, method, challenge: ask.challenge };
  const paid = await payer
    .pay({ to: ask.recipient, amount, requestId, purchase: JSON.stringify(purchase) })
    .catch((err) => {
      // It may have been sent, so the caller needs the id to continue rather than start again.
      if (err && typeof err === "object") err.requestId = requestId;
      throw err;
    });
  return collect(payer, url, opts, { hash: paid.hash, payer: paid.payer, requestId, challenge: ask.challenge });
}

/** Show the seller a payment until it delivers or clearly refuses. Never pays. */
async function collect(
  payer: Payer,
  url: string,
  opts: PaidFetchOptions,
  paid: { hash: string; payer: string; requestId: string; challenge: string },
): Promise<Response> {
  const headers = new Headers(opts.init?.headers);
  headers.set(PAYMENT_HEADERS.challenge, paid.challenge);
  headers.set(PAYMENT_HEADERS.transaction, paid.hash);
  headers.set(PAYMENT_HEADERS.signature, payer.sign(paid.payer, claimMessage(paid.challenge, paid.hash)));
  const waits = payer.retryMs ?? RETRY_MS;
  const fail = (code: "NOT_DELIVERED" | "PAYMENT_NOT_ACCEPTED", message: string) => {
    const err = new KleidiError(code, message);
    err.requestId = paid.requestId;
    return err;
  };
  let failed: Response | undefined;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { ...opts.init, headers }).catch((cause) => cause as Error);
    const answered = res instanceof Response;
    if (answered && res.status === 409) {
      // An earlier attempt used the payment and then failed. Its answer says more than this one.
      if (failed) return failed;
      throw fail("PAYMENT_NOT_ACCEPTED", `paid in ${paid.hash}, but the seller says that payment was already used`);
    }
    const temporary =
      !answered ||
      (!res.headers.has(PAYMENT_HEADERS.accepted) &&
        (res.status >= 500 || res.status === 429 || (res.status === 402 && res.headers.has("retry-after"))));
    if (!temporary) {
      if (res.status !== 402) return res;
      const reason = ((await res.json().catch(() => null)) as { error?: string } | null)?.error;
      throw fail("PAYMENT_NOT_ACCEPTED", `paid in ${paid.hash}, but the seller refused it: ${reason ?? res.status}`);
    }
    if (answered && res.status >= 500) failed = res;
    if (attempt === waits.length || opts.init?.signal?.aborted) {
      const why = answered ? `status ${res.status}` : "no answer";
      throw fail(
        "NOT_DELIVERED",
        `paid in ${paid.hash}, but the seller did not deliver (${why}). requestId: ${paid.requestId}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, waits[attempt]));
  }
}
