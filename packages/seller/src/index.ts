/**
 * Charge for an HTTP endpoint, from Kleidi wallets and any x402 wallet. The seller checks the
 * payment on Stellar directly and never needs the buyer's signer token or keys.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Asset, Keypair, Networks, TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import { openRpc, readTransfers } from "@kleidi/encoding";
import {
  LOCAL_TOKEN,
  LocalNetwork,
  PAYMENT_HEADERS,
  claimMessage,
  resolveNetwork,
  tokenAddress,
  type PaymentChallenge,
  type PaymentLookup,
} from "@kleidi/shared";

import { createX402, encodeHeader, requirementsFor, type X402Options } from "./x402.ts";

export { LocalNetwork, usdc, xlm } from "@kleidi/shared";
export type { X402Options } from "./x402.ts";

export type Payment = { txHash: string; payer: string; from: string; amount: bigint };

/** Remembers used payments. claim must return true only the first time, even under load. */
export type PaymentStore = { claim(txHash: string): boolean | Promise<boolean> };

export type PaywallOptions = {
  /** Price in the token's smallest unit. Use xlm("0.1") or usdc("0.1"). */
  price: bigint;
  /** Stellar address that gets paid. Buyers must have it on their vault's allow list. */
  recipient: string;
  /** "usdc" or a token contract. Defaults to XLM. */
  token?: string;
  /** "testnet" (default), "futurenet", "standalone", or a LocalNetwork for tests. */
  network?: string | LocalNetwork;
  rpcUrl?: string;
  /** How long a buyer has to pay. Defaults to 600 seconds. */
  ttlSeconds?: number;
  /**
   * Set both to run several servers or to accept payments across restarts.
   * By default they live in memory, so a restart cancels open challenges.
   */
  secret?: string;
  store?: PaymentStore;
  /** Accept x402 wallets. On by default on testnet. Pass false to turn it off. */
  x402?: X402Options | false;
};

const FACILITATORS: Record<string, string> = { testnet: "https://www.x402.org/facilitator" };

export type PaywallResult =
  /** Always send the headers. x402 wallets read them. */
  | { ok: true; payment: Payment; headers: Record<string, string> }
  | {
      ok: false;
      status: 402 | 409;
      body: PaymentChallenge | { error: string };
      headers: Record<string, string>;
    };

type Terms = { amount: string; recipient: string; token: string; network: string; resource: string };

/** Clock differences to allow between this server and the network. */
const SKEW_SECONDS = 10;
/**
 * How long a buyer who paid in time can still collect. Long enough to outlast an outage here
 * or a crash there.
 */
const COLLECT_SECONDS = 86_400;

function memoryStore(): PaymentStore {
  const used = new Set<string>();
  return {
    claim(txHash) {
      if (used.has(txHash)) return false;
      used.add(txHash);
      return true;
    },
  };
}

function stellarLookup(passphrase: string, server: rpc.Server): PaymentLookup {
  return async (txHash) => {
    // The buyer may see the payment a moment before this RPC server does.
    for (let attempt = 0; ; attempt++) {
      const tx = await server.getTransaction(txHash);
      if (tx.status === rpc.Api.GetTransactionStatus.FAILED) return { status: "failed" };
      if (tx.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        const parsed = TransactionBuilder.fromXDR(tx.envelopeXdr.toXDR("base64"), passphrase);
        const inner = "innerTransaction" in parsed ? parsed.innerTransaction : parsed;
        return {
          status: "success",
          time: Number(tx.createdAt),
          payer: inner.source,
          transfers: readTransfers(tx.events.contractEventsXdr),
        };
      }
      if (attempt === 5) return { status: "missing" };
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  };
}

export function createPaywall(opts: PaywallOptions) {
  if (opts.price <= 0n) throw new Error("price must be more than zero");
  if (Boolean(opts.secret) !== Boolean(opts.store)) {
    // A lasting secret with a store that forgets would accept the same payment again.
    throw new Error("set secret and store together");
  }
  let network: string;
  let token: string;
  let lookup: PaymentLookup;
  const ttl = opts.ttlSeconds ?? 600;
  let collectX402: ReturnType<typeof createX402> | undefined;
  if (opts.network instanceof LocalNetwork) {
    network = "local";
    token = opts.token ?? LOCAL_TOKEN;
    lookup = opts.network.lookup;
  } else {
    const resolved = resolveNetwork({ network: opts.network, rpcUrl: opts.rpcUrl });
    network = resolved.name;
    token = opts.token
      ? tokenAddress(opts.token, network)
      : Asset.native().contractId(resolved.passphrase as Networks);
    const server = openRpc(resolved);
    lookup = stellarLookup(resolved.passphrase, server);
    const x402 = opts.x402 === false ? null : (opts.x402 ?? {});
    const facilitatorUrl = x402?.facilitatorUrl ?? FACILITATORS[network];
    if (opts.x402 && !facilitatorUrl) throw new Error(`set x402.facilitatorUrl for ${network}`);
    if (x402 && facilitatorUrl) {
      collectX402 = createX402(
        server,
        resolved.passphrase,
        { price: opts.price, recipient: opts.recipient, token, network, ttlSeconds: ttl },
        { ...x402, facilitatorUrl },
      );
    }
  }
  const secret = opts.secret ?? randomBytes(32).toString("hex");
  const store = opts.store ?? memoryStore();

  const mac = (body: string) => createHmac("sha256", secret).update(body).digest("base64url");
  const termsFor = (resource: string): Terms => ({
    amount: opts.price.toString(),
    recipient: opts.recipient,
    token,
    network,
    resource,
  });

  /** The offer for x402 wallets. */
  function x402Offer(resource: string, error: string): Record<string, string> {
    if (!collectX402) return {};
    const accepts = [
      requirementsFor({ price: opts.price, recipient: opts.recipient, token, network, ttlSeconds: ttl }),
    ];
    const url = resource.slice(resource.indexOf(" ") + 1);
    return { "PAYMENT-REQUIRED": encodeHeader({ x402Version: 2, error, resource: { url }, accepts }) };
  }

  async function checkX402(resource: string, header: string): Promise<PaywallResult> {
    const outcome = await collectX402!(header);
    const settled = { network: `stellar:${network}`, transaction: outcome.txHash ?? "" };
    if (!outcome.ok) {
      const refusal = refuse(resource, outcome.reason);
      refusal.headers["PAYMENT-RESPONSE"] = encodeHeader({ success: false, errorReason: outcome.reason, ...settled });
      return refusal;
    }
    const { txHash, payer, amount } = outcome;
    const headers = { "PAYMENT-RESPONSE": encodeHeader({ success: true, payer, ...settled }) };
    if (!(await store.claim(txHash))) {
      return { ok: false, status: 409, body: { error: "payment was already used" }, headers };
    }
    return { ok: true, payment: { txHash, payer, from: payer, amount }, headers };
  }

  function refuse(resource: string, error: string): PaywallResult {
    const { resource: _, ...terms } = termsFor(resource);
    const body = Buffer.from(
      JSON.stringify({
        terms: termsFor(resource),
        issued: Math.floor(Date.now() / 1000),
        nonce: randomBytes(16).toString("hex"),
      }),
    ).toString("base64url");
    return { ok: false, status: 402, body: { error, challenge: `${body}.${mac(body)}`, ...terms }, headers: x402Offer(resource, error) };
  }

  /** Time the challenge was issued, or null if this paywall did not issue it for this resource. */
  function issuedAt(challenge: string, resource: string): number | null {
    const [body = "", tag = ""] = challenge.split(".");
    const expected = Buffer.from(mac(body));
    const given = Buffer.from(tag);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    return JSON.stringify(parsed.terms) === JSON.stringify(termsFor(resource)) ? parsed.issued : null;
  }

  return {
    /** Check one request. Use this directly if your framework has no adapter here. */
    async check(request: {
      /** What is being bought, for example "GET /report". */
      resource: string;
      header(name: string): string | null | undefined;
    }): Promise<PaywallResult> {
      const { resource } = request;
      const x402Payment = request.header("payment-signature");
      if (x402Payment && collectX402) return checkX402(resource, x402Payment);
      const challenge = request.header(PAYMENT_HEADERS.challenge);
      const txHash = request.header(PAYMENT_HEADERS.transaction)?.toLowerCase();
      const signature = request.header(PAYMENT_HEADERS.signature);
      if (!challenge || !txHash || !signature) return refuse(resource, "payment required");
      const issued = issuedAt(challenge, resource);
      if (issued === null) return refuse(resource, "challenge was not issued for this request");
      if (Date.now() / 1000 > issued + ttl + COLLECT_SECONDS) return refuse(resource, "challenge has expired");
      if (!/^[0-9a-f]{64}$/.test(txHash)) return refuse(resource, "invalid transaction hash");

      const record = await lookup(txHash);
      if (record.status !== "success") {
        const refusal = refuse(resource, `payment is ${record.status}`);
        // This server's view of the network can be behind the buyer's.
        if (record.status === "missing") refusal.headers["retry-after"] = "5";
        return refusal;
      }
      const signed = Keypair.fromPublicKey(record.payer).verify(
        claimMessage(challenge, txHash),
        Buffer.from(signature, "base64"),
      );
      if (!signed) return refuse(resource, "claim is not signed by the payer");
      if (record.time < issued - SKEW_SECONDS) {
        return refuse(resource, "payment is older than the challenge");
      }
      if (record.time > issued + ttl + SKEW_SECONDS) {
        return refuse(resource, "payment was made after the challenge expired");
      }
      const paid = record.transfers.find(
        (item) => item.token === token && item.to === opts.recipient && item.amount >= opts.price,
      );
      if (!paid) return refuse(resource, "transaction does not pay this price to this recipient");
      if (!(await store.claim(txHash))) {
        return { ok: false, status: 409, body: { error: "payment was already used" }, headers: {} };
      }
      return {
        ok: true,
        headers: { [PAYMENT_HEADERS.accepted]: txHash },
        payment: { txHash, payer: record.payer, from: paid.from, amount: paid.amount },
      };
    },
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

/** Middleware for Express, Connect, or a plain Node server. Sets req.payment. */
export function requirePayment(opts: PaywallOptions) {
  const paywall = createPaywall(opts);
  return async (
    req: IncomingMessage & { originalUrl?: string; payment?: Payment },
    res: ServerResponse,
    next: (err?: unknown) => void,
  ) => {
    let result: PaywallResult;
    try {
      result = await paywall.check({
        resource: `${req.method} ${req.originalUrl ?? req.url}`,
        header: (name) => {
          const value = req.headers[name];
          return Array.isArray(value) ? value[0] : value;
        },
      });
    } catch (err) {
      return next(err);
    }
    for (const [name, value] of Object.entries(result.headers)) res.setHeader(name, value);
    if (!result.ok) return sendJson(res, result.status, result.body);
    req.payment = result.payment;
    next();
  };
}

/** Wrapper for handlers that take a Request, such as Next.js routes, Hono, Bun, and Deno. */
export function withPayment(
  opts: PaywallOptions,
  handler: (request: Request, payment: Payment) => Response | Promise<Response>,
) {
  const paywall = createPaywall(opts);
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const result = await paywall.check({
      resource: `${request.method} ${url.pathname}${url.search}`,
      header: (name) => request.headers.get(name),
    });
    if (!result.ok) {
      return Response.json(result.body, {
        status: result.status,
        headers: { "cache-control": "no-store", ...result.headers },
      });
    }
    const response = await handler(request, result.payment);
    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(result.headers)) headers.set(name, value);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  };
}
