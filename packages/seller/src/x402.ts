/** Accept x402 v2 "exact" payments on Stellar. A facilitator sends them and pays the network fee. */
import { Address, Operation, TransactionBuilder, nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import { readTransfers } from "@kleidi/encoding";

export type X402Options = {
  /** Service that sends the payments. Defaults to https://www.x402.org/facilitator on testnet. */
  facilitatorUrl?: string;
  /** Extra headers for the facilitator, such as an API key. */
  headers?: Record<string, string>;
};

export type X402Terms = {
  price: bigint;
  recipient: string;
  token: string;
  network: string;
  ttlSeconds: number;
};

export type X402Outcome =
  | { ok: true; txHash: string; payer: string; amount: bigint }
  | { ok: false; reason: string; txHash?: string };

type Settlement = { success: boolean; transaction?: string; errorReason?: string };

/** Waits between attempts when a busy facilitator could not send, and between looks at the chain. */
export type X402Timing = { resendMs: number[]; lookMs: number[] };
const TIMING: X402Timing = { resendMs: [3000, 6000], lookMs: [0, 1000, 2000, 3000, 4000, 5000] };

export const encodeHeader = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64");
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function requirementsFor(terms: X402Terms) {
  return {
    scheme: "exact",
    network: `stellar:${terms.network}`,
    asset: terms.token,
    amount: terms.price.toString(),
    payTo: terms.recipient,
    maxTimeoutSeconds: Math.min(terms.ttlSeconds, 300),
    extra: { areFeesSponsored: true },
  };
}

/** The payment inside a PAYMENT-SIGNATURE header, or a reason to refuse it. */
function readPayment(header: string, terms: X402Terms, passphrase: string) {
  try {
    const payload = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
    if (payload.x402Version !== 2) return "only x402 version 2 is supported";
    const wanted = requirementsFor(terms);
    for (const field of ["scheme", "network", "asset", "amount", "payTo"] as const) {
      if (payload.accepted?.[field] !== wanted[field]) return `payment does not match the offer: ${field}`;
    }
    const parsed = TransactionBuilder.fromXDR(payload.payload.transaction, passphrase);
    const [operation, ...others] = parsed.operations as Operation.InvokeHostFunction[];
    const call = operation?.func?.type === "hostFunctionTypeInvokeContract" ? operation.func.invokeContract : null;
    if (others.length || !call) return "payment is not a single token transfer";
    const [from, to, amount] = call.args;
    const isTransfer =
      Address.fromScAddress(call.contractAddress).toString() === terms.token &&
      call.functionName.toString() === "transfer" &&
      call.args.length === 3 &&
      to!.toXDR("base64") === Address.fromString(terms.recipient).toScVal().toXDR("base64") &&
      amount!.toXDR("base64") === nativeToScVal(terms.price, { type: "i128" }).toXDR("base64");
    const auth = authOf(operation);
    if (!isTransfer || !auth.length) return "payment is not a signed transfer of this price to this seller";
    return { payload, payer: Address.fromScVal(from!).toString(), auth };
  } catch {
    return "payment header is not valid";
  }
}

function authOf(operation: Operation.InvokeHostFunction | undefined): string[] {
  return (operation?.auth ?? []).map((entry) => entry.toXDR("base64"));
}

export function createX402(
  server: rpc.Server,
  passphrase: string,
  terms: X402Terms,
  opts: X402Options & { facilitatorUrl: string },
  timing: X402Timing = TIMING,
) {
  const requirements = requirementsFor(terms);

  async function settle(payload: unknown): Promise<Settlement | null> {
    try {
      const res = await fetch(`${opts.facilitatorUrl.replace(/\/$/, "")}/settle`, {
        method: "POST",
        headers: { "content-type": "application/json", ...opts.headers },
        body: JSON.stringify({ x402Version: 2, paymentPayload: payload, paymentRequirements: requirements }),
        signal: AbortSignal.timeout(90_000),
      });
      const body = (await res.json()) as Settlement;
      if (typeof body?.success === "boolean") return body;
      console.error(`x402 facilitator answered ${res.status} without a result`);
    } catch (err) {
      console.error(`x402 facilitator did not answer: ${(err as Error).message}`);
    }
    return null;
  }

  /** Is this transaction that exact signed payment, made after the given ledger? */
  async function isPayment(txHash: string, payment: { payer: string; auth: string[] }, after: number) {
    const tx = await server.getTransaction(txHash);
    if (tx.status !== rpc.Api.GetTransactionStatus.SUCCESS || tx.ledger <= after) return false;
    const parsed = TransactionBuilder.fromXDR(tx.envelopeXdr.toXDR("base64"), passphrase);
    const inner = "innerTransaction" in parsed ? parsed.innerTransaction : parsed;
    const used = authOf(inner.operations[0] as Operation.InvokeHostFunction);
    return (
      payment.auth.every((entry) => used.includes(entry)) &&
      readTransfers(tx.events.contractEventsXdr).some(
        (item) =>
          item.token === terms.token &&
          item.from === payment.payer &&
          item.to === terms.recipient &&
          item.amount === terms.price,
      )
    );
  }

  /** Look for the payment on chain, by hash if the facilitator gave one. */
  async function findPayment(payment: { payer: string; auth: string[] }, after: number, hash?: string) {
    const topic = [
      nativeToScVal("transfer", { type: "symbol" }),
      Address.fromString(payment.payer).toScVal(),
      Address.fromString(terms.recipient).toScVal(),
    ].map((item) => item.toXDR("base64"));
    for (const ms of timing.lookMs) {
      await wait(ms);
      try {
        const hashes = hash
          ? [hash]
          : (
              await server.getEvents({
                startLedger: after,
                filters: [{ type: "contract", contractIds: [terms.token], topics: [topic, [...topic, "*"]] }],
                limit: 100,
              })
            ).events.map((event) => event.txHash);
        for (const item of hashes) if (await isPayment(item, payment, after)) return item;
      } catch (err) {
        console.error(`could not check an x402 payment yet: ${(err as Error).message}`);
      }
    }
    return undefined;
  }

  /** Collect a payment. It counts only once it is seen on Stellar, whatever the facilitator says. */
  return async function collect(header: string): Promise<X402Outcome> {
    const payment = readPayment(header, terms, passphrase);
    if (typeof payment === "string") return { ok: false, reason: payment };
    // Anyone can copy a finished payment from the public ledger, so only one made after this
    // request arrived may count.
    const { sequence: after } = await server.getLatestLedger();
    let result = await settle(payment.payload);
    for (const ms of timing.resendMs) {
      // Not sent at all. The signature can only be collected once, so trying again is safe.
      if (result?.success !== false || !/transaction_submission/.test(result.errorReason ?? "")) break;
      await wait(ms);
      result = await settle(payment.payload);
    }
    const hash = /^[0-9a-f]{64}$/i.test(result?.transaction ?? "") ? result!.transaction!.toLowerCase() : undefined;
    const unclear = !result || result.errorReason === "unexpected_settle_error";
    if (result && !result.success && !hash && !unclear) {
      return { ok: false, reason: result.errorReason ?? "payment was not accepted" };
    }
    const txHash = await findPayment(payment, after, hash);
    if (txHash) return { ok: true, txHash, payer: payment.payer, amount: terms.price };
    return { ok: false, reason: "the payment was not seen on Stellar", txHash: hash };
  };
}
