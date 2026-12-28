// The parts of node:crypto, node:path, node:url and node:http that the wallet uses.
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { Buffer } from "./host.js";

const bytes = (data) => (typeof data === "string" ? Buffer.from(data, "utf8") : data);
const onlySha256 = (name) => {
  if (name !== "sha256") throw new Error(`${name} is not supported here`);
};

export const randomBytes = (size) => Buffer.from(crypto.getRandomValues(new Uint8Array(size)));
export const randomUUID = () => crypto.randomUUID();
export function createHash(name) {
  onlySha256(name);
  const state = sha256.create();
  const hash = {
    update: (data) => (state.update(bytes(data)), hash),
    digest: (encoding) => {
      const out = Buffer.from(state.digest());
      return encoding ? out.toString(encoding) : out;
    },
  };
  return hash;
}
export function hkdfSync(name, key, salt, info, length) {
  onlySha256(name);
  return new Uint8Array(hkdf(sha256, bytes(key), bytes(salt), bytes(info), length)).buffer;
}
export const timingSafeEqual = (a, b) => a.length === b.length && a.reduce((diff, byte, i) => diff | (byte ^ b[i]), 0) === 0;

export function join(...parts) {
  const out = [];
  for (const part of parts.join("/").split("/")) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return `/${out.join("/")}`;
}
export const dirname = (path) => join(path, "..");
/** Only used to find the vault program, which is put there by index.js. */
export const fileURLToPath = () => "/kleidi/src/file.js";
export const createServer = () => {
  throw new Error("there is no server in a browser");
};
