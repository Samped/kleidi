export type KleidiErrorCode =
  | "LIMIT_EXCEEDED"
  | "RECIPIENT_NOT_ALLOWED"
  | "FROZEN"
  | "PENDING"
  | "DAILY_LIMIT_EXCEEDED"
  | "BAD_KEY"
  | "BAD_LANE"
  | "UNKNOWN";

export class KleidiError extends Error {
  code: KleidiErrorCode;
  constructor(code: KleidiErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

// Vault error numbers from contracts/vault/src/lib.rs.
const VAULT_ERRORS: Record<number, KleidiErrorCode> = {
  1: "FROZEN",
  2: "BAD_KEY",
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
