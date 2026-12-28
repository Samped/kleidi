/** The x402 v2 "exact" scheme on Stellar: https://docs.x402.org */
import { randomUUID } from "node:crypto";
import { KleidiError } from "./errors.ts";
import type { PaidFetchOptions, Payer } from "./fetch.ts";

type Requirements = {
  scheme: string;
  network: string;
  asset: string;
  amount: string;
  payTo: string;
  maxTimeoutSeconds?: number;
  extra?: { areFeesSponsored?: boolean };
};

type PaymentRequired = {
  x402Version: number;
  error?: string;
  resource?: unknown;
  accepts: Requirements[];
  extensions?: unknown;
};

type Settlement = { success?: boolean; transaction?: string; errorReason?: string; errorMessage?: string };

/** About one ledger each, the time a facilitator needs to free its account. */
const RESEND_WAITS_MS = [3000, 6000, 9000];

function decode<T>(header: string | null): T | null {
  if (!header) return null;
  try {
    const value = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

/** The x402 terms in a 402 response, or null if it does not use x402. */
export function readPaymentRequired(res: Response): PaymentRequired | null {
  const terms = decode<PaymentRequired>(res.headers.get("payment-required"));
  return terms && Array.isArray(terms.accepts) ? terms : null;
}

/** Pick the cheapest offer this wallet can pay. */
export function chooseOffer(
  terms: PaymentRequired,
  payer: Pick<Payer, "network" | "token">,
  opts: PaidFetchOptions,
): Requirements {
  const network = `stellar:${payer.network}`;
  if (terms.x402Version !== 2) {
    throw new KleidiError("PAYMENT_NOT_ACCEPTED", `x402 version ${terms.x402Version} is not supported`);
  }
  const payable = terms.accepts.filter(
    (item) =>
      item?.scheme === "exact" &&
      item.network === network &&
      item.asset === payer.token &&
      typeof item.payTo === "string" &&
      /^[1-9]\d*$/.test(item.amount) &&
      item.extra?.areFeesSponsored === true,
  );
  if (!payable.length) {
    const offers = terms.accepts.map((item) => `${item?.scheme} ${item?.asset} on ${item?.network}`).join("; ");
    throw new KleidiError(
      "PAYMENT_NOT_ACCEPTED",
      `the seller accepts ${offers || "nothing"}; this wallet pays exact ${payer.token} on ${network}`,
    );
  }
  const allowed = payable.filter((item) => !opts.recipient || item.payTo === opts.recipient);
  if (!allowed.length) {
    throw new KleidiError("RECIPIENT_NOT_ALLOWED", `the seller asked to pay ${payable[0]!.payTo}`);
  }
  const best = allowed.reduce((a, b) => (BigInt(b.amount) < BigInt(a.amount) ? b : a));
  if (BigInt(best.amount) > opts.maxPrice) {
    throw new KleidiError("PRICE_TOO_HIGH", `the price is ${best.amount}, above maxPrice ${opts.maxPrice}`);
  }
  return best;
}

/** Sign the payment, hand it to the seller, and work out what happened to it. */
export async function payX402(
  payer: Payer,
  url: string,
  opts: PaidFetchOptions,
  terms: PaymentRequired,
): Promise<Response> {
  const accepted = chooseOffer(terms, payer, opts);
  if (!payer.handOver) {
    throw new KleidiError("PAYMENT_NOT_ACCEPTED", "the local wallet cannot pay x402 sellers");
  }
  const requestId = opts.requestId ?? `x402-${randomUUID()}`;
  const { result, hash } = await payer.handOver(
    {
      to: accepted.payTo,
      amount: BigInt(accepted.amount),
      requestId,
      timeoutSeconds: accepted.maxTimeoutSeconds ?? 60,
    },
    async (transaction) => {
      const headers = new Headers(opts.init?.headers);
      const payment = {
        x402Version: 2,
        payload: { transaction },
        ...(terms.extensions ? { extensions: terms.extensions } : {}),
        ...(terms.resource ? { resource: terms.resource } : {}),
        accepted,
      };
      headers.set("PAYMENT-SIGNATURE", Buffer.from(JSON.stringify(payment)).toString("base64"));
      for (let attempt = 1; ; attempt++) {
        const res = await fetch(url, { ...opts.init, headers }).catch((cause) => cause as Error);
        const settled =
          res instanceof Response ? decode<Settlement>(res.headers.get("payment-response")) : null;
        // A busy facilitator can fail to send. The same signature can only be collected once,
        // so offering it again cannot pay twice.
        const notSent = settled?.success === false && /transaction_submission/.test(settled.errorReason ?? "");
        if (!notSent || attempt === RESEND_WAITS_MS.length + 1) {
          return { result: { res, settled }, hash: settled?.transaction || undefined };
        }
        await new Promise((resolve) => setTimeout(resolve, RESEND_WAITS_MS[attempt - 1]! * (0.5 + Math.random())));
      }
    },
  );
  const { res, settled } = result;
  if (!(res instanceof Response)) {
    if (hash) throw new KleidiError("PAYMENT_NOT_ACCEPTED", `paid in ${hash}, but the seller did not answer`);
    throw new KleidiError(
      "PENDING",
      `the seller did not answer after getting payment ${requestId}, so it may still be taken`,
    );
  }
  if (res.status === 402 || settled?.success === false) {
    const why =
      (settled?.errorMessage || settled?.errorReason || readPaymentRequired(res)?.error)?.slice(0, 200) ||
      `status ${res.status}`;
    if (!hash && why.includes("fee_exceeds_maximum")) {
      throw new KleidiError(
        "PAYMENT_NOT_ACCEPTED",
        `nothing was paid: this vault's network fee is above the seller's limit. Vaults made with Kleidi 0.1.2 or earlier cost more, so create a new one to buy from x402 sellers (${why})`,
      );
    }
    throw new KleidiError(
      "PAYMENT_NOT_ACCEPTED",
      hash ? `paid in ${hash}, but the seller refused it: ${why}` : `the seller refused the payment: ${why}`,
    );
  }
  return res;
}
