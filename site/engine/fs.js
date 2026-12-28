// The part of node:fs that the wallet uses, on a folder in memory.
import { Buffer, files, touch } from "./host.js";

const missing = (path) => Object.assign(new Error(`ENOENT: no such file, open '${path}'`), { code: "ENOENT" });

export const existsSync = (path) => files.has(path);
export const mkdirSync = () => undefined;
export function readFileSync(path, encoding) {
  if (!files.has(path)) throw missing(path);
  const data = files.get(path);
  if (encoding) return typeof data === "string" ? data : Buffer.from(data).toString(encoding);
  return Buffer.from(data);
}
export function writeFileSync(path, data) {
  files.set(path, data);
  touch();
}
export function renameSync(from, to) {
  writeFileSync(to, readFileSync(from, "utf8"));
  files.delete(from);
}
export const copyFileSync = (from, to) => writeFileSync(to, readFileSync(from, "utf8"));
export function unlinkSync(path) {
  if (!files.delete(path)) throw missing(path);
  touch();
}
