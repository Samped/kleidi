// Email login, the linked vaults and the online wallets, kept by Supabase. Wallets are encrypted
// before they get here, by online.js.

import { SUPABASE_KEY, SUPABASE_URL } from "./config.js";

const local = ["127.0.0.1", "localhost"].includes(location.hostname);
/** The preview on your own computer has a test login built in. */
export const testing = !SUPABASE_URL && local;
export const ready = !!SUPABASE_URL || local;
const base = SUPABASE_URL || new URL("../test-accounts", location.href).href;
const SAVED = "kleidi-session";

const problem = (code, message) => Object.assign(new Error(message), { code });
let session = JSON.parse(localStorage.getItem(SAVED) ?? "null");
let renewing;

export const user = () => session && { id: session.id, email: session.email };

function keep(data) {
  session = data && {
    id: data.user.id, email: data.user.email, access: data.access_token, refresh: data.refresh_token,
    until: Date.now() + data.expires_in * 1000,
  };
  if (session) localStorage.setItem(SAVED, JSON.stringify(session));
  else localStorage.removeItem(SAVED);
}

async function send(path, { method = "POST", body, token, prefer } = {}) {
  let res;
  try {
    res = await fetch(base + path, {
      method,
      headers: { apikey: SUPABASE_KEY, authorization: `Bearer ${token ?? SUPABASE_KEY}`, "content-type": "application/json", ...(prefer && { prefer }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw problem("OFFLINE", "The login service did not answer. Check your connection and try again.");
  }
  const data = await res.json().catch(() => null);
  if (res.ok) return data;
  const code = data?.error_code ?? data?.code;
  if (res.status === 429) throw problem("SLOW_DOWN", "Too many tries. Wait a minute, then try again.");
  if (code === "otp_expired") throw problem("BAD_CODE", "That code is wrong or too old. Check it, or ask for a new one.");
  throw problem(res.status === 401 ? "LOGGED_OUT" : String(code), data?.msg ?? data?.message ?? "The login service had a problem. Try again.");
}

export const sendCode = (email) => send("/auth/v1/otp", { body: { email, create_user: true } });
export const logIn = async (email, code) => keep(await send("/auth/v1/verify", { body: { type: "email", email, token: code } }));

export async function logOut() {
  const token = session?.access;
  keep(null);
  if (token) await send("/auth/v1/logout?scope=local", { token }).catch(() => undefined);
}

async function renew() {
  // Another tab may have renewed it already, and each renewal works once.
  const saved = JSON.parse(localStorage.getItem(SAVED) ?? "null");
  if (saved && saved.access !== session?.access) session = saved;
  if (session.until - Date.now() > 60_000) return;
  try {
    keep(await send("/auth/v1/token?grant_type=refresh_token", { body: { refresh_token: session.refresh } }));
  } catch (err) {
    if (["OFFLINE", "SLOW_DOWN"].includes(err.code)) throw err;
    keep(null);
    throw problem("LOGGED_OUT", "Your login has ended. Log in again.");
  }
}

/** Proof of the login, renewed when it is about to run out. */
export async function token() {
  if (!session) throw problem("LOGGED_OUT", "Log in first.");
  if (session.until - Date.now() < 60_000) await (renewing ??= renew().finally(() => (renewing = undefined)));
  return session.access;
}

async function rest(path, options) {
  const access = await token();
  try {
    return await send(`/rest/v1/${path}`, { ...options, token: access });
  } catch (err) {
    if (err.code === "LOGGED_OUT") keep(null);
    throw err;
  }
}

export const vaults = () => rest("vaults?select=address,name&order=created_at", { method: "GET" });
export const linkVault = (address, name) => rest("vaults", { body: { address, name } }).catch((err) => {
  // 23505: it is linked already, which is what was asked for.
  if (err.code !== "23505") throw err;
});
export const renameVault = (address, name) => rest(`vaults?address=eq.${address}`, { method: "PATCH", body: { name } });
export const unlinkVault = (address) => rest(`vaults?address=eq.${address}`, { method: "DELETE" });

const whole = "return=representation";
/** Online wallets, without their contents. */
export const wallets = () => rest("wallets?select=id,address,version,locks&order=created_at", { method: "GET" }).catch((err) => {
  // The database is older than this page. Everything else still works.
  if (err.code === "PGRST205") return [];
  throw err;
});
export const readWallet = async (id) => (await rest(`wallets?id=eq.${id}&select=id,address,version,locks,data`, { method: "GET" }))[0];
export const walletVersion = async (id) => (await rest(`wallets?id=eq.${id}&select=version`, { method: "GET" }))[0]?.version;
export const addWallet = (row) => rest("wallets", { body: row });
/** Save over one known version. False means that another tab or device saved first. */
export const saveWallet = async (id, version, changes) =>
  (await rest(`wallets?id=eq.${id}&version=eq.${version}&select=version`, { method: "PATCH", body: { ...changes, version: version + 1 }, prefer: whole })).length === 1;
export const deleteWallet = (id) => rest(`wallets?id=eq.${id}`, { method: "DELETE" });

export async function deleteAccount() {
  await rest("rpc/delete_me", { body: {} });
  keep(null);
}
