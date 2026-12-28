// Wallets that live in the account and run in this page. Everything is encrypted here before it is
// saved. Neither Kleidi nor Supabase ever gets the password, the recovery key, or a key that pays.
//
// A random key locks the wallet's files. That key is saved twice: locked with the password, and
// locked with the recovery key from the file people download.

import * as account from "./account.js";

const problem = (code, message) => Object.assign(new Error(message), { code });
const IDLE_MS = 30 * 60_000;
export const MIN_PASSWORD = 10;

let engine;
const loadEngine = async () => (engine ??= await import("./engine.js"));

// ---------- locks ----------

const encode = (bytes) => {
  let text = "";
  for (let i = 0; i < bytes.length; i += 32_768) text += String.fromCharCode(...bytes.subarray(i, i + 32_768));
  return btoa(text);
};
const decode = (text) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
const utf8 = (text) => new TextEncoder().encode(text);
const random = (size) => crypto.getRandomValues(new Uint8Array(size));
const importKey = (bytes) => crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);

/** `label` ties the result to one wallet and one purpose, so it cannot be swapped for another. */
export async function seal(key, label, bytes) {
  const iv = random(12);
  const locked = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(label) }, key, bytes));
  return `${encode(iv)}.${encode(locked)}`;
}
export async function unseal(key, label, text) {
  const [iv, locked] = text.split(".").map(decode);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: utf8(label) }, key, locked));
}

/** Slow and memory-hungry on purpose, so guessing passwords is too. */
async function passwordKey(password, salt) {
  const { scryptAsync } = await loadEngine();
  return importKey(await scryptAsync(utf8(password.normalize("NFKC")), salt, { N: 2 ** 17, r: 8, p: 1, dkLen: 32 }));
}
async function passwordLock(id, password, dataKey) {
  const salt = random(16);
  return { salt: encode(salt), box: await seal(await passwordKey(password, salt), `kleidi:${id}:password`, dataKey) };
}

export function passwordProblem(password, again, email) {
  if (password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters. A few random words work well.`;
  if (new Set(password).size < 5 || password.toLowerCase() === email?.toLowerCase()) return "That password is too easy to guess.";
  if (password !== again) return "The two passwords are not the same.";
  return "";
}

// ---------- the open wallet ----------

/** Rows from the account: [{ id, address, version, locks }] */
let rows = [];
/** The wallet that is unlocked: { id, address, version, dataKey, raw } */
let current;
let lastUse = 0;
let queue = Promise.resolve();

export const refresh = async () => (rows = await account.wallets());
const rowOf = (address) => rows.find((row) => row.address === address);
export const has = (address) => !!rowOf(address);
/** A wallet whose creation stopped halfway. */
export const unfinished = () => rows.find((row) => !row.address);
export const addresses = () => rows.filter((row) => row.address).map((row) => row.address);
export const isOpen = (address) => !!current && current.address === address;

export function lock() {
  current = undefined;
  engine?.close();
}

async function save(mine, changes = {}) {
  const data = await seal(mine.dataKey, `kleidi:${mine.id}:data`, utf8(JSON.stringify(engine.contents())));
  const address = engine.vaultAddress();
  if (current !== mine) throw problem("LOCKED", "The wallet was locked. Unlock it and try again.");
  let saved;
  try {
    saved = await account.saveWallet(mine.id, mine.version, { data, ...(address && !mine.address && { address }), ...changes });
  } catch (err) {
    // The answer may have been lost after it was saved. Look before saying it failed.
    if (err.code !== "OFFLINE" || (await account.walletVersion(mine.id).catch(() => 0)) !== mine.version + 1) throw err;
    saved = false;
  }
  if (!saved) {
    mine.stale = true;
    throw problem("CHANGED", "This wallet was used on another device just now. Look at your payments before you try again.");
  }
  mine.version++;
  if (address) mine.address = address;
}

/** Fetch another website through Kleidi, because a browser may not read it directly. */
async function relay(url, init) {
  const res = await fetch(new URL("../api/relay/", location.href), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${await account.token()}` },
    body: JSON.stringify({ url, headers: Object.fromEntries(new Headers(init.headers)) }),
    signal: AbortSignal.timeout(60_000),
  });
  const data = await res.json();
  if (!res.ok) throw problem("NOT_REACHED", data.message);
  const empty = [101, 204, 205, 304].includes(data.status);
  return new Response(empty ? null : decode(data.body), { status: data.status, headers: data.headers });
}

async function load(mine) {
  const row = await account.readWallet(mine.id);
  if (!row) throw problem("GONE", "This wallet was deleted.");
  const files = JSON.parse(new TextDecoder().decode(await unseal(mine.dataKey, `kleidi:${mine.id}:data`, row.data)));
  mine.version = row.version;
  mine.address = row.address;
  mine.stale = false;
  engine.open(files, { save: () => save(mine), relay });
}

async function start(id, raw) {
  await loadEngine();
  const mine = { id, dataKey: await importKey(raw), raw };
  await load(mine);
  current = mine;
  lastUse = Date.now();
}

/** Do one thing at a time with the open wallet, in all tabs, starting from what was saved last. */
function use(address, task, looking = false) {
  const run = queue.then(() => navigator.locks.request("kleidi-wallet", async () => {
    const mine = current;
    if (!mine || mine.address !== address) throw problem("LOCKED", "Unlock your wallet first.");
    if (!looking) lastUse = Date.now();
    if (mine.stale || (await account.walletVersion(mine.id)) !== mine.version) await load(mine);
    try {
      return await task(mine);
    } finally {
      if (!looking) lastUse = Date.now();
    }
  }));
  queue = run.catch(() => undefined);
  return run;
}

/** `now` is what the page last read from the vault. Only changes to the rules need it. */
export const call = (address, name, body, now) => use(address, () => engine.run(name, body, now));
/** The same for the page's own regular look, which does not keep the wallet unlocked. */
export const look = (address) => use(address, () => engine.run("wallet"), true);

// ---------- unlock ----------

async function openPassword(row, password) {
  const { salt, box } = row.locks.password;
  const key = await passwordKey(password, decode(salt));
  return unseal(key, `kleidi:${row.id}:password`, box).catch(() => { throw problem("WRONG_PASSWORD", "That password is not right."); });
}

const latest = async (id) => {
  await refresh();
  const row = rows.find((item) => item.id === id);
  if (!row) throw problem("GONE", "This wallet was deleted.");
  return row;
};

export async function unlock(address, password) {
  // Read again, in case the password was changed on another device.
  const row = await latest(rowOf(address).id);
  await start(row.id, await openPassword(row, password));
}

async function setPassword(mine, password) {
  const locks = { ...(await latest(mine.id)).locks, password: await passwordLock(mine.id, password, mine.raw) };
  await save(mine, { locks });
  await refresh();
}
export const changePassword = (address, password) => use(address, (mine) => setPassword(mine, password));

/** Open the wallet with the recovery file, and give it a new password. */
export async function recover(address, text, password) {
  const row = await latest(rowOf(address).id);
  let file;
  try {
    file = JSON.parse(text);
  } catch {}
  if (file?.kind !== "kleidi-recovery" || typeof file.key !== "string") throw problem("BAD_FILE", "That is not a Kleidi recovery file.");
  let raw;
  try {
    raw = await unseal(await importKey(decode(file.key)), `kleidi:${row.id}:recovery`, row.locks.recovery.box);
  } catch {
    throw problem("BAD_FILE", "That recovery file is for another wallet.");
  }
  await start(row.id, raw);
  await changePassword(address, password);
}

/** The recovery file, as text. */
export const recoveryFile = (address) => use(address, (mine) => JSON.stringify({
  kind: "kleidi-recovery",
  about: "Keep this file private and somewhere safe. With it and your Kleidi login, you can open this wallet if you forget the password.",
  vault: mine.address,
  key: engine.contents()["recovery.key"],
}, null, 2));
export const recoverySaved = (address) => use(address, async () => {
  engine.put("recovery-saved", "yes");
  await engine.flush();
});

// ---------- create ----------

/** Make a wallet, or finish one that stopped halfway. Resolves with the vault's address. */
export async function create(password, say) {
  await refresh();
  const row = unfinished();
  if (row) {
    await start(row.id, await openPassword(row, password));
  } else {
    await loadEngine();
    const id = crypto.randomUUID();
    const raw = random(32);
    const recovery = random(32);
    const dataKey = await importKey(raw);
    const locks = {
      password: await passwordLock(id, password, raw),
      recovery: { box: await seal(await importKey(recovery), `kleidi:${id}:recovery`, raw) },
    };
    const files = { "recovery.key": encode(recovery) };
    await account.addWallet({ id, locks, data: await seal(dataKey, `kleidi:${id}:data`, utf8(JSON.stringify(files))) });
    await start(id, raw);
  }
  const address = await navigator.locks.request("kleidi-wallet", async () => {
    const made = await engine.create(say);
    await engine.flush();
    return made;
  });
  await refresh();
  return address;
}

export async function remove(address) {
  const { id } = rowOf(address);
  if (current?.id === id) lock();
  await account.deleteWallet(id);
  await refresh();
}

/** Lock again when nobody is using it. Resolves the page's question "did it just lock?". */
export function lockWhenIdle() {
  if (!current || !current.address || Date.now() - lastUse < IDLE_MS) return false;
  lock();
  return true;
}
