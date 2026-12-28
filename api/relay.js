/**
 * Fetches a paid API for a wallet that runs in the browser, because browsers may not read most
 * other websites. Only for people who are logged in. It never gets a key: a payment is already
 * signed, for one seller and one amount, before it comes through here.
 */
import { lookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { SUPABASE_KEY, SUPABASE_URL } from "../site/app/config.js";

const MAX_BODY = 16 * 1024;
const MAX_REPLY = 1_000_000;
const TIMEOUT_MS = 45_000;
const FORWARD = /^(accept|content-type|payment-signature|x-kleidi-(challenge|transaction|signature))$/;

const inside = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]]) inside.addSubnet(net, bits);
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]) inside.addSubnet(net, bits, "ipv6");
const internet = new BlockList();
internet.addSubnet("2000::", 3, "ipv6");

/** Whether an address is on the open internet, and not inside a private network. */
export function isPublic(ip) {
  const kind = isIP(ip);
  if (kind === 4) return !inside.check(ip);
  return kind === 6 && internet.check(ip, "ipv6") && !inside.check(ip, "ipv6");
}

const refuse = (status, message) => Object.assign(new Error(message), { status });

/** Checked when connecting, so a name cannot point somewhere else a moment later. */
const safeLookup = (name, options, done) =>
  lookup(name, { ...options, all: true }, (err, found) => {
    if (err) return done(err);
    const good = found.filter(({ address }) => isPublic(address));
    if (!good.length || good.length !== found.length) return done(refuse(400, "that address is not on the open internet"));
    options.all ? done(null, good) : done(null, good[0].address, good[0].family);
  });

async function loggedIn(authorization) {
  if (!/^Bearer [\w.-]+$/.test(authorization ?? "")) return false;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SUPABASE_KEY, authorization }, signal: AbortSignal.timeout(10_000) });
  return res.ok;
}

function get(url, headers, allowLocal) {
  return new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const req = client.request(url, { method: "GET", headers, ...(allowLocal ? {} : { lookup: safeLookup }), agent: false, signal: AbortSignal.timeout(TIMEOUT_MS) }, (res) => {
      const chunks = [];
      let size = 0;
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_REPLY) return req.destroy(refuse(502, "the reply is larger than 1 MB"));
        chunks.push(chunk);
      });
      res.on("error", reject);
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end();
  });
}

async function readBody(req) {
  // Vercel has read it already.
  if (req.body !== undefined) return typeof req.body === "string" ? JSON.parse(req.body) : req.body;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > MAX_BODY) throw refuse(413, "request too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function relay({ check = loggedIn, allowLocal = false } = {}) {
  return async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method !== "POST") throw refuse(405, "use POST");
      if (!(await check(req.headers.authorization))) throw refuse(401, "log in first");
      const body = await readBody(req).catch((err) => { throw err.status ? err : refuse(400, "expected JSON"); });
      let url;
      try {
        url = new URL(body?.url);
      } catch {
        throw refuse(400, "that is not a full web address");
      }
      if (!allowLocal) {
        if (url.protocol !== "https:" || url.port) throw refuse(400, "the address must start with https and use the usual port");
        const host = url.hostname.replace(/^\[|\]$/g, "");
        if (isIP(host) && !isPublic(host)) throw refuse(400, "that address is not on the open internet");
      }
      if (url.username || url.password) throw refuse(400, "leave the user name and password out of the address");
      const headers = { "user-agent": "kleidi", "accept-encoding": "identity" };
      for (const [name, value] of Object.entries(body.headers ?? {})) {
        if (FORWARD.test(name) && typeof value === "string") headers[name] = value;
      }
      const got = await get(url, headers, allowLocal);
      const back = Object.fromEntries(Object.entries(got.headers).filter(([name]) => /^(content-type|retry-after|payment-(required|response)|x-kleidi-[a-z-]+)$/.test(name)).map(([name, value]) => [name, String(value)]));
      send(200, { status: got.status, headers: back, body: got.body.toString("base64") });
    } catch (err) {
      send(err.status ?? 502, { message: err.status ? err.message : "that website did not answer" });
    }
  };
}

export default relay();
