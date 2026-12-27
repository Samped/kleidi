import { createHash, randomBytes } from "node:crypto";

export type Transfer = { token: string; from: string; to: string; amount: bigint };

/** What a seller needs to know about a payment. No buyer secrets are involved. */
export type PaymentRecord =
  | { status: "missing" | "failed" }
  | {
      status: "success";
      /** When the payment happened, in seconds. */
      time: number;
      /** The account that sent the transaction. It must also sign the claim. */
      payer: string;
      transfers: Transfer[];
    };

export type PaymentLookup = (txHash: string) => Promise<PaymentRecord>;

/** Body of a 402 response from @kleidi/seller. */
export type PaymentChallenge = {
  error: string;
  challenge: string;
  amount: string;
  recipient: string;
  token: string;
  network: string;
};

export const PAYMENT_HEADERS = {
  challenge: "x-kleidi-challenge",
  transaction: "x-kleidi-transaction",
  signature: "x-kleidi-signature",
  /** Set by the seller once it has used up a payment. Offering it again would be pointless. */
  accepted: "x-kleidi-accepted",
} as const;

/** Bytes the payer signs to claim a payment, so nobody else can use its transaction hash. */
export function claimMessage(challenge: string, txHash: string): Buffer {
  return createHash("sha256")
    .update(JSON.stringify(["kleidi-claim-v1", challenge, txHash]))
    .digest();
}

export type NetworkName = "testnet" | "futurenet" | "standalone" | "local";

export type NetworkOptions = { network?: string; rpcUrl?: string };

const NETWORKS: Record<string, { passphrase: string; rpcUrl: string; friendbotUrl: string }> = {
  testnet: {
    passphrase: "Test SDF Network ; September 2015",
    rpcUrl: "https://soroban-testnet.stellar.org",
    friendbotUrl: "https://friendbot.stellar.org",
  },
  futurenet: {
    passphrase: "Test SDF Future Network ; October 2022",
    rpcUrl: "https://rpc-futurenet.stellar.org",
    friendbotUrl: "https://friendbot-futurenet.stellar.org",
  },
  standalone: {
    passphrase: "Standalone Network ; February 2017",
    rpcUrl: "http://localhost:8000/rpc",
    friendbotUrl: "http://localhost:8000/friendbot",
  },
};

/** The same for USDC, which also has 7 decimals on Stellar. */
export const usdc = xlm;

/** Circle's USDC, the usual currency of x402 sellers. */
const USDC: Record<string, string> = {
  testnet: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
};

/** Turn "usdc" into its contract address on this network. Addresses pass through. */
export function tokenAddress(token: string, network: string): string {
  if (token.toLowerCase() !== "usdc") return token;
  const address = Object.hasOwn(USDC, network) ? USDC[network] : undefined;
  if (!address) throw new Error(`Kleidi does not know a USDC contract on ${network}`);
  return address;
}

/** Real networks Kleidi can use. Mainnet is refused because the contracts are not audited. */
export function resolveNetwork(opts: NetworkOptions = {}) {
  const name = opts.network ?? "testnet";
  const known = Object.hasOwn(NETWORKS, name) ? NETWORKS[name] : undefined;
  if (!known) {
    const reason = ["mainnet", "public", "pubnet"].includes(name)
      ? "Kleidi is not audited, so mainnet is disabled"
      : `unknown network "${name}"`;
    throw new Error(`${reason}. Use one of: ${Object.keys(NETWORKS).join(", ")}`);
  }
  const rpcUrl = opts.rpcUrl ?? process.env.KLEIDI_RPC_URL ?? known.rpcUrl;
  return { ...known, name, rpcUrl, allowHttp: rpcUrl.startsWith("http://") };
}

/** Convert an amount such as "0.1" XLM to stroops, the unit used everywhere else. */
export function xlm(amount: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(amount);
  if (!match) throw new Error(`"${amount}" is not an amount with up to 7 decimals`);
  return BigInt(match[1]!) * 10_000_000n + BigInt((match[2] ?? "").padEnd(7, "0"));
}

export const LOCAL_TOKEN = "LOCAL";

/** An in-memory payment ledger. A local wallet writes to it and a local seller reads from it. */
export class LocalNetwork {
  private payments = new Map<string, PaymentRecord>();

  record(payer: string, transfer: Transfer): string {
    const hash = randomBytes(32).toString("hex");
    this.payments.set(hash, {
      status: "success",
      time: Math.floor(Date.now() / 1000),
      payer,
      transfers: [transfer],
    });
    return hash;
  }

  lookup: PaymentLookup = async (txHash) => this.payments.get(txHash) ?? { status: "missing" };
}
