export type KleidiErrorCode =
  | "LIMIT_EXCEEDED"
  | "RECIPIENT_NOT_ALLOWED"
  | "FROZEN"
  | "PENDING"
  | "DAILY_LIMIT_EXCEEDED"
  | "BAD_KEY"
  | "BAD_LANE"
  | "ALREADY_PAID"
  | "INSUFFICIENT_BALANCE"
  | "NOT_SET_UP"
  | "SIGNER_OFFLINE"
  | "PRICE_TOO_HIGH"
  | "PAYMENT_NOT_ACCEPTED"
  | "NOT_DELIVERED"
  | "UNKNOWN";

/** What to do about each error. */
const HINTS: Partial<Record<KleidiErrorCode, string>> = {
  LIMIT_EXCEEDED: "Pay less, or ask the owner to raise the limit with `kleidi limits`.",
  DAILY_LIMIT_EXCEEDED: "Wait for earlier payments to leave the 24 hour window, or raise the limit.",
  RECIPIENT_NOT_ALLOWED: "Ask the owner to add the recipient with `kleidi allow <address>`.",
  FROZEN: "The owner can run `kleidi unfreeze` once it is safe.",
  PENDING: "Do not pay again with a new requestId. Wait, run `kleidi recover-pending`, then retry.",
  BAD_KEY: "The signer does not match the vault. Check that it uses the same .secrets folder. If the owner replaced the keys, connect this computer again.",
  ALREADY_PAID: "Read the result with receipt(requestId). Use a new requestId for a new payment.",
  INSUFFICIENT_BALANCE: "Send more funds to the vault address.",
  NOT_SET_UP: "Run `npx kleidi init` in this folder, or set KLEIDI_HOME.",
  SIGNER_OFFLINE: "Start it with `npx kleidi start`.",
  NOT_DELIVERED: "Call fetch again with the same requestId to collect it without paying again.",
  PRICE_TOO_HIGH: "Nothing was paid. Raise maxPrice if the price is acceptable.",
};

export class KleidiError extends Error {
  code: KleidiErrorCode;
  hint?: string;
  /** Set when a purchase had started. Pass it to fetch to continue that purchase. */
  requestId?: string;
  constructor(code: KleidiErrorCode, message: string) {
    super(message);
    this.name = "KleidiError";
    this.code = code;
    this.hint = HINTS[code];
  }
}

// Vault error numbers from contracts/vault/src/lib.rs.
const VAULT_ERRORS: Record<number, KleidiErrorCode> = {
  1: "FROZEN",
  2: "BAD_KEY",
  8: "BAD_KEY",
  4: "RECIPIENT_NOT_ALLOWED",
  5: "LIMIT_EXCEEDED",
  6: "DAILY_LIMIT_EXCEEDED",
  9: "BAD_LANE",
  12: "PENDING",
  16: "LIMIT_EXCEEDED",
  18: "PENDING",
};

export function mapContractError(raw: string): KleidiError {
  // A rejection inside __check_auth surfaces as Error(Auth, InvalidAction). The vault's own
  // error number is then only in the diagnostic events, as {"error":{"contract":4}}.
  const numbers = [...raw.matchAll(/#(\d+)\b|"error":\{"contract":(\d+)\}/g)].map((match) =>
    Number(match[1] ?? match[2]),
  );
  if (numbers.length) {
    const number = numbers.find((n) => VAULT_ERRORS[n]) ?? numbers[0]!;
    const code = VAULT_ERRORS[number] ?? "UNKNOWN";
    return new KleidiError(code, `rejected on chain with contract error #${number} (${code})`);
  }
  const text = raw.toLowerCase();
  if (text.includes("recipient")) return new KleidiError("RECIPIENT_NOT_ALLOWED", raw);
  if (text.includes("frozen")) return new KleidiError("FROZEN", raw);
  if (text.includes("dailylimit")) return new KleidiError("DAILY_LIMIT_EXCEEDED", raw);
  if (text.includes("limitexceeded") || text.includes("lanebudget")) {
    return new KleidiError("LIMIT_EXCEEDED", raw);
  }
  if (text.includes("pending")) return new KleidiError("PENDING", raw);
  if (text.includes("badkey")) return new KleidiError("BAD_KEY", raw);
  return new KleidiError("UNKNOWN", raw);
}
