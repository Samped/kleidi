/** The connection between this computer and the Kleidi website. Only a fingerprint of its key is saved. */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite, readJson } from "@kleidi/shared";

/** The website that may connect. KLEIDI_SITE changes it, for people who host their own. */
export const SITE = new URL(process.env.KLEIDI_SITE ?? "https://samped.github.io/kleidi/");
const MAX_LINKS = 5;

type Links = { links: Array<{ hash: string; at: number }> };
const fingerprint = (key: string) => createHash("sha256").update(key).digest();
const file = (secrets: string) => join(secrets, "web.json");
const read = (secrets: string) => readJson<Links>(file(secrets), { links: [] }).links;

export function addLink(secrets: string, port: number) {
  const key = randomBytes(24).toString("hex");
  const links = [...read(secrets), { hash: fingerprint(key).toString("hex"), at: Date.now() }].slice(-MAX_LINKS);
  atomicWrite(file(secrets), JSON.stringify({ links }));
  return new URL(`app/#connect=${port}.${key}`, SITE).href;
}

export function knownLink(secrets: string, key: unknown) {
  if (typeof key !== "string" || !/^[0-9a-f]{48}$/.test(key)) return false;
  const given = fingerprint(key);
  return read(secrets).some(({ hash }) => timingSafeEqual(Buffer.from(hash, "hex"), given));
}

export function removeLinks(secrets: string, key?: string) {
  const links = key ? read(secrets).filter(({ hash }) => hash !== fingerprint(key).toString("hex")) : [];
  if (links.length) atomicWrite(file(secrets), JSON.stringify({ links }));
  else if (existsSync(file(secrets))) unlinkSync(file(secrets));
}

export const linkCount = (secrets: string) => read(secrets).length;
