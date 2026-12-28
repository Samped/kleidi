/**
 * A stand-in for Supabase, for previews and tests on one computer. Accounts live in memory, no
 * email is sent, and the code is part of the answer. It is never part of the published website.
 */
import { randomBytes, randomInt, randomUUID } from "node:crypto";

export function testAccounts({ lifetime = 3600 } = {}) {
  const codes = new Map();
  const users = new Map(); // email -> { id, email, vaults }
  const access = new Map();
  const refresh = new Map();
  const start = (user) => {
    const tokens = { access_token: randomBytes(16).toString("hex"), refresh_token: randomBytes(16).toString("hex") };
    access.set(tokens.access_token, { user, until: Date.now() + lifetime * 1000 });
    refresh.set(tokens.refresh_token, user);
    return [200, { ...tokens, expires_in: lifetime, user: { id: user.id, email: user.email } }];
  };
  const answer = (method, url, body, token) => {
    const path = url.pathname;
    if (path === "/auth/v1/otp") {
      const email = String(body.email).toLowerCase();
      if (!/^\S+@\S+\.\S+$/.test(email)) return [400, { error_code: "validation_failed", msg: "Unable to validate email address: invalid format" }];
      const last = codes.get(email);
      if (last && Date.now() - last.at < 2000) return [429, { error_code: "over_email_send_rate_limit", msg: "slow down" }];
      const code = String(randomInt(100_000_000)).padStart(8, "0");
      codes.set(email, { code, at: Date.now() });
      return [200, { test_code: code }];
    }
    if (path === "/auth/v1/verify") {
      const email = String(body.email).toLowerCase();
      if (codes.get(email)?.code !== body.token) return [403, { error_code: "otp_expired", msg: "Token has expired or is invalid" }];
      codes.delete(email);
      if (!users.has(email)) users.set(email, { id: randomUUID(), email, vaults: [], wallets: [] });
      return start(users.get(email));
    }
    if (path === "/auth/v1/token") {
      const user = refresh.get(body.refresh_token);
      refresh.delete(body.refresh_token);
      return user ? start(user) : [400, { error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" }];
    }
    const login = access.get(token);
    if (!login || login.until < Date.now()) return [401, { code: "PGRST301", message: "JWT expired" }];
    const { user } = login;
    if (path === "/auth/v1/user") return [200, { id: user.id, email: user.email }];
    if (path === "/auth/v1/logout") return access.delete(token), [204];
    if (path === "/rest/v1/rpc/delete_me") {
      users.delete(user.email);
      for (const [key, item] of access) if (item.user === user) access.delete(key);
      for (const [key, item] of refresh) if (item === user) refresh.delete(key);
      return [204];
    }
    if (path === "/rest/v1/wallets") {
      const is = (name) => url.searchParams.get(name)?.replace(/^eq\./, "");
      const mine = user.wallets.filter((item) => (!is("id") || item.id === is("id")) && (!is("version") || String(item.version) === is("version")));
      if (method === "GET") return [200, mine.map((item) => Object.fromEntries(is("select").split(",").map((name) => [name, item[name]])))];
      if (method === "POST") return user.wallets.push({ address: null, version: 1, ...body }), [201];
      if (method === "PATCH") for (const item of mine) Object.assign(item, body);
      if (method === "DELETE") user.wallets = user.wallets.filter((item) => !mine.includes(item));
      return method === "PATCH" ? [200, mine.map(({ version }) => ({ version }))] : [204];
    }
    if (path !== "/rest/v1/vaults") return [404, { message: "not found" }];
    const address = url.searchParams.get("address")?.replace(/^eq\./, "");
    if (method === "GET") return [200, user.vaults];
    if (method === "POST") {
      if (!/^C[A-Z2-7]{55}$/.test(body.address)) return [400, { code: "23514", message: "bad address" }];
      if (user.vaults.some((item) => item.address === body.address)) return [409, { code: "23505", message: "duplicate" }];
      user.vaults.push({ address: body.address, name: body.name ?? "" });
      return [201];
    }
    if (method === "PATCH") for (const item of user.vaults) if (item.address === address) item.name = body.name;
    if (method === "DELETE") user.vaults = user.vaults.filter((item) => item.address !== address);
    return [204];
  };
  const handle = async (req, res, prefix) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const url = new URL(req.url.slice(prefix.length), "http://localhost");
    const [status, body] = answer(req.method, url, JSON.parse(Buffer.concat(chunks).toString() || "{}"), (req.headers.authorization ?? "").replace("Bearer ", ""));
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(body && JSON.stringify(body));
  };
  /** For the relay, which asks who is calling. */
  handle.check = async (authorization) => access.has((authorization ?? "").replace("Bearer ", ""));
  return handle;
}
