// The wallet, running in the browser. It is the same code as the npm packages, with the folder
// `.secrets` kept in memory and saved to the account, encrypted, by ../app/online.js.

import { Asset } from "@stellar/stellar-sdk";
import { Kleidi, xlm } from "@kleidi/sdk";
import { KleidiSigner, answerSigner } from "@kleidi/signer";
import { resolveNetwork, tokenAddress } from "@kleidi/shared";
import { init } from "../../packages/cli/src/init.ts";
import { computers, connectComputer, connectionFile } from "../../packages/cli/src/ops.mjs";
import { keysHere, readChange } from "../../packages/cli/src/owner.ts";
import { paymentRows } from "../../packages/cli/src/payments.ts";
import wasm from "../../packages/cli/wasm/kleidi_vault.wasm";
import { FOLDER, clean, files, flush, host, touch, trouble } from "./host.js";

export { scryptAsync } from "@noble/hashes/scrypt.js";
export { flush };

const RECORDS = `${FOLDER}/signer/records.json`;
const DELIVERIES = `${FOLDER}/deliveries.json`;
const PROGRAM = "/kleidi/wasm/kleidi_vault.wasm";
const MAX_REPLY = 100_000;
const KEEP_DELIVERIES = 1_000_000;

const read = (path, fallback) => (files.has(path) ? JSON.parse(files.get(path)) : fallback);
const state = () => read(`${FOLDER}/wallet.json`, null);
let loaded;

/** Use this wallet's files. They replace the ones that were open. */
export function open(saved, { save, relay }) {
  files.clear();
  files.set(PROGRAM, wasm);
  for (const [name, text] of Object.entries(saved)) files.set(`${FOLDER}/${name}`, text);
  loaded = undefined;
  host.save = save;
  host.relay = relay;
  clean();
}

/** Forget every key in memory. */
export function close() {
  files.clear();
  loaded = undefined;
  clean();
}

/** The files to save. Finished payments no longer need their signed copy, which is large. */
export function contents() {
  const out = {};
  for (const [path, text] of files) {
    if (!path.startsWith(`${FOLDER}/`) || path.endsWith(".tmp")) continue;
    out[path.slice(FOLDER.length + 1)] = path === RECORDS
      ? JSON.stringify(JSON.parse(text), (key, value) => (value?.signedEntryXdr && ["confirmed", "failed"].includes(value.status) ? { ...value, signedEntryXdr: undefined } : value))
      : text;
  }
  return out;
}

export function put(name, text) {
  files.set(`${FOLDER}/${name}`, text);
  touch();
}

host.signer = (url, request) => {
  const { vaultAddress, network } = state();
  const signer = new KleidiSigner({ dataDir: `${FOLDER}/signer`, token: "", networkPassphrase: resolveNetwork({ network }).passphrase, vaultAddress });
  let answer;
  try {
    answer = answerSigner(signer, vaultAddress, request.method ?? "GET", url.pathname, request.body ? JSON.parse(request.body) : {});
  } catch (err) {
    answer = { status: 400, body: { error: err.message, code: err.code ?? "SIGNER_ERROR" } };
  }
  return new Response(JSON.stringify(answer.body), { status: answer.status });
};

const wallet = async () => (loaded ??= await Kleidi.load());

function symbol() {
  const { token, network } = state();
  const net = resolveNetwork({ network });
  if (token === Asset.native().contractId(net.passphrase)) return "XLM";
  return token === tokenAddress("usdc", net.name) ? "USDC" : null;
}
const units = (amount) => (symbol() ? xlm(amount) : BigInt(amount));

function text(value, name) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name} is missing`);
  return value.trim();
}

/** Create the wallet, or carry on with one whose setup stopped halfway. Resolves with the vault. */
export async function create(log) {
  if (state() && !state().setup) return state().vaultAddress;
  const made = await init({ recipients: [], maxPayment: xlm("5"), dailyLimit: xlm("20"), recoveryDelay: 15, lanes: 1, port: 8787, log });
  return made.vaultAddress;
}
export const vaultAddress = () => state()?.vaultAddress ?? null;

/** Keep what was bought, newest first, so it can be read again from any device. */
function keepDelivery(requestId, delivery) {
  const all = Object.entries({ ...read(DELIVERIES, {}), [requestId]: delivery }).sort(([, a], [, b]) => b.at - a.at);
  let size = 0;
  put("deliveries.json", JSON.stringify(Object.fromEntries(all.filter(([, item]) => (size += item.body.length) <= KEEP_DELIVERIES))));
}

async function buy(body) {
  const url = new URL(text(body.url, "URL"));
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("the URL must start with http or https");
  const requestId = text(body.requestId, "requestId");
  const maxPrice = body.again ? BigInt(read(RECORDS, {})[requestId]?.amount ?? 0) : units(text(body.maxPrice, "maximum price"));
  const res = await (await wallet()).fetch(url.href, { maxPrice, requestId });
  const reply = await res.text();
  const paid = paymentRows(read(RECORDS, {})).find((row) => row.requestId === requestId && row.status === "confirmed");
  const got = {
    requestId, url: url.href, status: res.status, contentType: res.headers.get("content-type"),
    body: reply.slice(0, MAX_REPLY), truncated: reply.length > MAX_REPLY, txHash: paid?.txHash, amount: paid?.amount,
  };
  if (paid && res.ok) keepDelivery(requestId, { ...got, at: Date.now() });
  return got;
}

/** `now` is what the page last read from the vault: { maxPayment, dailyLimit, recipients, lanes, pool }. */
async function change(body, now) {
  const plan = await readChange(body.action, body, {
    units,
    show: (raw) => `${symbol() ? Number(raw) / 1e7 : raw} ${symbol() ?? "units"}`,
    now: async () => now,
    fetch: buy,
  });
  try {
    return await plan.run();
  } finally {
    loaded = undefined;
  }
}

const actions = {
  wallet: async () => ({
    vault: vaultAddress(),
    signerOnline: true,
    can: keysHere(FOLDER),
    payments: paymentRows(read(RECORDS, {})).slice(0, 200),
    deliveries: read(DELIVERIES, {}),
    computers: computers(),
    recoverySaved: files.has(`${FOLDER}/recovery-saved`),
  }),
  check: async (body) => {
    await (await wallet()).check({ to: text(body.to, "recipient"), amount: units(text(body.amount, "amount")) });
    return { ok: true };
  },
  pay: async (body) => {
    const paid = await (await wallet()).pay({ to: text(body.to, "recipient"), amount: units(text(body.amount, "amount")), requestId: text(body.requestId, "requestId") });
    return { requestId: paid.requestId, txHash: paid.hash, laneId: paid.laneId, step: paid.stepBefore };
  },
  settle: async () => (await (await wallet()).recoverPending()) ?? { recovered: false },
  fetch: buy,
  change,
  // Resolves with the file for another computer: a new one, or the one of a lane it already has.
  connect: async (body) => {
    if (body.lane) return connectionFile(Number(body.lane));
    const budget = units(text(body.budget, "daily budget"));
    if (budget <= 0n) throw new Error("the daily budget must be more than zero");
    try {
      return await connectComputer(budget);
    } finally {
      loaded = undefined;
    }
  },
};

export async function run(name, body = {}, now) {
  trouble.error = undefined;
  let result;
  try {
    result = await actions[name](body, now);
  } catch (err) {
    const cause = trouble.error ?? err;
    await flush().catch(() => undefined);
    throw cause;
  }
  await flush();
  return result;
}
