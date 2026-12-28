// What the wallet code gets in a browser instead of a computer: a folder in memory, and a network
// that waits until that folder is saved to the account.

import { Buffer } from "buffer/";

export { Buffer };
export const FOLDER = "/wallet";
export const process = { env: { KLEIDI_HOME: "/", KLEIDI_DATA_DIR: FOLDER }, pid: 0, cwd: () => "/", on() {} };

export const files = new Map();
export const host = {
  /** Saves the folder to the account. */
  save: async () => {},
  /** Fetches another website for the wallet. */
  relay: async () => { throw new Error("no relay"); },
  /** Answers what the wallet asks its signer. */
  signer: () => { throw new Error("no signer"); },
};
let dirty = false;
let saving = Promise.resolve();
export const touch = () => { dirty = true; };
export const clean = () => { dirty = false; };
/** Why the last save failed. The wallet code only sees that its request failed. */
export const trouble = { error: undefined };

/** Save everything written so far. */
export function flush() {
  const run = saving.then(async () => {
    if (!dirty) return;
    dirty = false;
    try {
      await host.save();
      trouble.error = undefined;
    } catch (err) {
      dirty = true;
      trouble.error = err;
      throw err;
    }
  });
  saving = run.catch(() => undefined);
  return run;
}

const STELLAR = ["https://soroban-testnet.stellar.org", "https://friendbot.stellar.org"];

/** Every request the wallet makes goes through here. */
export async function fetch(input, init = {}) {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.hostname === "127.0.0.1" && url.port === "8787") return host.signer(url, init);
  // A key or a payment must be in the account before anyone else hears of it. If this tab closes
  // now, the next one still knows what was signed.
  await flush();
  if (STELLAR.includes(url.origin)) return globalThis.fetch(input, init);
  return host.relay(url.href, init);
}
