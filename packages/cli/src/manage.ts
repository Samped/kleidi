/** Commands to look at the wallet, change one rule at a time, and connect an agent. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Kleidi } from "@kleidi/sdk";
import { readJson } from "@kleidi/shared";
import { readCoins, showAmount } from "./amount.ts";
import { readWallet, secretsPath, setup, tokenSymbol } from "./local.ts";
import { readChange } from "./owner.ts";
import { paymentRows } from "./payments.ts";

const print = (value: unknown) => console.log(JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));

function table(rows: string[][]) {
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((row) => row[i]!.length)));
  for (const row of rows) console.log(row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i]!))).join("  "));
}

const json = { type: "boolean", default: false } as const;

export function payments(args: string[]) {
  const { values } = parseArgs({ args, options: { json, limit: { type: "string", default: "20" } } });
  if (!/^[1-9]\d*$/.test(values.limit)) throw new Error("--limit must be a whole number above zero");
  const symbol = tokenSymbol(readWallet());
  const all = paymentRows(readJson(join(secretsPath(), "signer", "records.json"), {}));
  const rows = all.slice(0, Number(values.limit));
  if (values.json) return print(rows);
  if (!rows.length) return console.log("No payments from this computer yet.");
  const states: Record<string, string> = { confirmed: "paid", submitted: "waiting", pending: "waiting", failed: "not paid" };
  table([
    ["WHEN", "AMOUNT", "STATE", "TO", "REQUEST ID"],
    ...rows.map((row) => [row.at ? new Date(row.at).toISOString().slice(0, 16).replace("T", " ") : "earlier", showAmount(row.amount, symbol), states[row.status] ?? row.status, row.url ?? row.to, row.requestId]),
  ]);
  if (all.length > rows.length) console.log(`\n${all.length - rows.length} more. Add --limit ${all.length} to see them all.`);
}

export async function recipients(args: string[]) {
  const { values } = parseArgs({ args, options: { json } });
  const list = await (await Kleidi.load()).recipients();
  if (values.json) return print(list);
  console.log(list.length ? list.join("\n") : "This wallet cannot pay anyone.");
}

export async function lanes(args: string[]) {
  const { values } = parseArgs({ args, options: { json } });
  const list = await (await Kleidi.load()).lanes();
  if (values.json) return print(list);
  const symbol = tokenSymbol(readWallet());
  table([
    ["LANE", "NEXT KEY", "SPENT TODAY", "DAILY BUDGET", "KEY FINGERPRINT"],
    ...list.map((lane) => [String(lane.laneId), String(lane.step + 1), showAmount(lane.spentToday, symbol), showAmount(lane.budget, symbol), lane.keyHash]),
  ]);
}

/** Read the rules from the vault, change some of them, and leave the others as they are. */
async function changeRules(asJson: boolean, change: (now: { maxPayment: bigint; dailyLimit: bigint; recipients: string[] }) => { maxPayment?: bigint; dailyLimit?: bigint; recipients?: string[] }) {
  const wallet = await Kleidi.load();
  const [status, list] = await Promise.all([wallet.status(), wallet.recipients()]);
  const now = { maxPayment: BigInt(status.max_payment), dailyLimit: BigInt(status.daily_limit), recipients: list };
  const next = { ...now, ...change(now) };
  const saved = readWallet();
  const symbol = tokenSymbol(saved);
  const plan = await readChange("policy", { maxPayment: String(next.maxPayment), dailyLimit: String(next.dailyLimit), recipients: next.recipients }, {
    now: async () => ({ maxPayment: String(now.maxPayment), dailyLimit: String(now.dailyLimit), recipients: list, lanes: [], pool: saved.poolAddress ?? null }),
    units: BigInt,
    show: (raw) => showAmount(raw, symbol),
    fetch: async () => undefined,
  });
  await plan.run();
  if (asJson) return print({ maxPayment: next.maxPayment, dailyLimit: next.dailyLimit, recipients: next.recipients });
  for (const [name, value] of plan.lines) console.log(`${name}: ${value}`);
}

export async function limits(args: string[]) {
  const { values } = parseArgs({ args, options: { json, "max-payment": { type: "string" }, "daily-limit": { type: "string" } } });
  const symbol = tokenSymbol(readWallet());
  const [max, daily] = [values["max-payment"], values["daily-limit"]];
  if (max !== undefined || daily !== undefined) {
    return changeRules(values.json, () => ({
      ...(max !== undefined && { maxPayment: readCoins(max, symbol) }),
      ...(daily !== undefined && { dailyLimit: readCoins(daily, symbol) }),
    }));
  }
  const wallet = await Kleidi.load();
  const [status, spent] = await Promise.all([wallet.status(), wallet.spentLastDay()]);
  if (values.json) return print({ maxPayment: status.max_payment, dailyLimit: status.daily_limit, spentLastDay: spent });
  table([
    ["Most in one payment", showAmount(status.max_payment, symbol)],
    ["Most in 24 hours", showAmount(status.daily_limit, symbol)],
    ["Spent in the last 24 hours", showAmount(spent, symbol)],
  ]);
}

export async function allow(args: string[], allowed: boolean) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { json } });
  if (!positionals.length) throw new Error(`usage: kleidi ${allowed ? "allow" : "disallow"} <address...>`);
  return changeRules(values.json, ({ recipients: list }) => {
    if (allowed) return { recipients: [...list, ...positionals] };
    const unknown = positionals.find((item) => !list.includes(item));
    if (unknown) throw new Error(`${unknown} is not an approved address; see \`kleidi recipients\``);
    return { recipients: list.filter((item) => !positionals.includes(item)) };
  });
}

export async function addLane(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { budget: { type: "string", default: "20" } } });
  const [lane] = positionals;
  if (lane !== undefined && !/^[1-7]$/.test(lane)) throw new Error("the lane must be a number from 1 to 7");
  const budget = readCoins(values.budget, tokenSymbol(readWallet()));
  if (budget <= 0n) throw new Error("--budget must be more than zero");
  const ops = await import("./ops.mjs");
  return print(await ops.addLane(lane === undefined ? undefined : Number(lane), budget));
}

/** Add the wallet to .mcp.json here, and leave everything else in that file alone. */
export function agent(args: string[], folder = process.cwd()) {
  const { values } = parseArgs({ args, options: { site: { type: "string", multiple: true, default: [] }, print: { type: "boolean", default: false } } });
  const sites = values.site.map((site) => {
    if (!URL.canParse(site) || !/^https?:$/.test(new URL(site).protocol)) throw new Error(`"${site}" is not a web address, such as https://api.example.com`);
    return new URL(site).origin;
  });
  readWallet();
  const path = join(folder, ".mcp.json");
  let file: any = {};
  if (existsSync(path)) {
    try {
      file = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      throw new Error(`${path} is not valid JSON; fix or move it, then try again`);
    }
    if (!file || typeof file !== "object" || Array.isArray(file)) throw new Error(`${path} does not hold agent settings`);
  }
  const { mcp, installed } = setup();
  const before = file.mcpServers?.kleidi?.env?.KLEIDI_FETCH_ORIGINS;
  const origins = sites.length ? sites.join(",") : before;
  const kleidi = { ...mcp, env: { ...mcp.env, ...(origins && { KLEIDI_FETCH_ORIGINS: origins }) } };
  const text = `${JSON.stringify({ ...file, mcpServers: { ...file.mcpServers, kleidi } }, null, 2)}\n`;
  if (values.print) return console.log(text.trimEnd());
  writeFileSync(path, text);
  console.log(`Saved ${path}`);
  console.log(origins ? `Your agent can pay, and buy from ${origins.replaceAll(",", ", ")}.` : "Your agent can pay approved addresses. To let it buy from an API, add --site https://api.example.com.");
  if (installed && !existsSync(join(folder, "node_modules", "@kleidi", "mcp"))) console.log("\nOne more step in this folder:\n  npm install @kleidi/mcp");
  console.log("\nStart Claude Code in this folder and allow the kleidi server. Other MCP agents take the same settings.");
  if (existsSync(join(secretsPath(), "owner.seed"))) {
    console.log("\nThe owner key is on this computer. An agent that can read files can read it, so move it before the wallet matters to you.");
  }
}
