/** Amounts as people type them on the command line. */
import { xlm } from "@kleidi/shared";

/** What the wallet's token is called, or null for a token Kleidi does not know. */
export type Coin = "XLM" | "USDC" | null;

const COINS = /^(\d+(?:\.\d+)?|\.\d+)\s*([a-z]*)$/i;

function coins(text: string, symbol: Coin): bigint {
  const [, number, unit] = COINS.exec(text.trim()) ?? [];
  if (!number) throw new Error(`"${text}" is not an amount; use a number, such as 0.1 or 5${(symbol ?? "xlm").toLowerCase()}`);
  if (!symbol) throw new Error("this wallet's token has no known name, so type amounts in its smallest unit");
  if (unit && unit.toUpperCase() !== symbol) throw new Error(`this wallet holds ${symbol}, not ${unit.toUpperCase()}`);
  return xlm(number.startsWith(".") ? `0${number}` : number);
}

/**
 * An amount given in its own place, such as `pay <to> <amount>`. A whole number is in stroops, as it
 * always was. With a decimal point or a unit (0.1, 5xlm) it is in coins.
 */
export function readAmount(text: string, symbol: Coin): bigint {
  return /^\d+$/.test(text.trim()) ? BigInt(text.trim()) : coins(text, symbol);
}

/** An amount given to an option, such as `--daily-limit 20`. Always in coins, like the options of `init`. */
export function readCoins(text: string, symbol: Coin): bigint {
  return !symbol && /^\d+$/.test(text.trim()) ? BigInt(text.trim()) : coins(text, symbol);
}

export function showAmount(raw: bigint | string, symbol: Coin): string {
  if (!symbol) return `${raw} units`;
  const value = BigInt(raw);
  const part = (value % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
  return `${value / 10_000_000n}${part && `.${part}`} ${symbol}`;
}
