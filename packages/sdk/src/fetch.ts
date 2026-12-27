import { PAYMENT_HEADERS, claimMessage, sha256Hex, type PaymentChallenge } from "@kleidi/shared";
import { KleidiError } from "./errors.ts";

export type PaidFetchOptions = {
  /** The most this request may cost, in stroops. Use xlm("0.1") for XLM. */
  maxPrice: bigint;
  /** Refuse to pay anyone else. The vault's allow list always applies as well. */
  recipient?: string;
  /** Passed to fetch. A body must be reusable, so use a string or bytes, not a stream. */
  init?: RequestInit;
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
};

/** Fetch a URL and pay once if it answers 402 with a challenge from @kleidi/seller. */
export async function paidFetch(payer: Payer, url: string, opts: PaidFetchOptions): Promise<Response> {
  const first = await fetch(url, opts.init);
  if (first.status !== 402) return first;
  const ask = (await first.json().catch(() => null)) as PaymentChallenge | null;
  if (!ask?.challenge || !/^\d+$/.test(ask.amount ?? "") || !ask.recipient) {
    throw new KleidiError("PAYMENT_NOT_ACCEPTED", "the 402 response is not a Kleidi challenge");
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
