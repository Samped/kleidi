export type KleidiErrorCode =
  | "LIMIT_EXCEEDED"
  | "RECIPIENT_NOT_ALLOWED"
  | "FROZEN"
  | "PENDING"
  | "DAILY_LIMIT_EXCEEDED"
  | "BAD_KEY"
  | "UNKNOWN";

export class KleidiError extends Error {
  code: KleidiErrorCode;
  constructor(code: KleidiErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export function mapContractError(raw: string): KleidiError {
  const text = raw.toLowerCase();
  if (text.includes("recipient") || text.includes("#4") || text.includes("recipientnotallowed")) {
    return new KleidiError("RECIPIENT_NOT_ALLOWED", raw);
  }
  if (text.includes("frozen") || text.includes("#1")) {
    return new KleidiError("FROZEN", raw);
  }
  if (text.includes("dailylimit") || text.includes("#6")) {
    return new KleidiError("DAILY_LIMIT_EXCEEDED", raw);
  }
  if (text.includes("limitexceeded") || text.includes("#5") || text.includes("lanebudget")) {
    return new KleidiError("LIMIT_EXCEEDED", raw);
  }
  if (text.includes("pending")) {
    return new KleidiError("PENDING", raw);
  }
  if (text.includes("badkey") || text.includes("#2")) {
    return new KleidiError("BAD_KEY", raw);
  }
  return new KleidiError("UNKNOWN", raw);
}
