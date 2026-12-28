/**
 * The dashboard: a page on this computer that shows the wallet and can make payments.
 * It can create a wallet, pay, and run owner actions with the keys on this computer. The Kleidi
 * website can connect too, but anything beyond a normal payment needs a click on this page first.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Asset } from "@stellar/stellar-sdk";
import { Kleidi, LocalKleidi, LocalNetwork, xlm } from "@kleidi/sdk";
import { requirePayment } from "@kleidi/seller";
import { keysHere, readChange, type Change } from "./owner.ts";
import { SITE, addLink, knownLink, linkCount, removeLinks } from "./weblink.ts";
import { dataDir, projectRoot, readJson, resolveNetwork, tokenAddress } from "@kleidi/shared";

const HERE = dirname(fileURLToPath(import.meta.url));
const FILES = join(HERE, "..", "ui");
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};
/** Fixed list, so a request can never name another file. */
const PAGES = ["index.html", "app.css", "app.js", "controls.js", "shared.js", "key.js", "icon.svg", "logo.svg", "fonts/geist.woff2", "fonts/geist-mono.woff2"];
const MAX_BODY = 64 * 1024;
const MAX_REPLY = 100_000;
const CHAIN_CACHE_MS = 5000;
/** How long a request from the website waits for a click here. */
const ASK_MS = 5 * 60_000;
/** What the website may do without a click here: look, stop things, and pay within the rules. */
const FROM_WEB = new Set(["GET /api/wallet", "POST /api/check", "POST /api/pay", "POST /api/settle", "POST /api/signer", "POST /api/ask", "POST /api/asked", "POST /api/unlink"]);

type Lane = { laneId: number; step: number; keyHash: string; budget: string; spentToday: string };
type Chain = {
  frozen: boolean;
  /** A recovery is waiting to replace the payment keys. */
  recovering: boolean;
  balance: string;
  maxPayment: string;
  dailyLimit: string;
  spent: string;
  lanes: Lane[];
};
/** What the page may know about a payment. Signed entries and purchase challenges are left out. */
type Row = {
  requestId: string;
  to: string;
  amount: string;
  status: string;
  laneId: number;
  step: number;
  keyHash?: string;
  txHash?: string;
  url?: string;
  kind: "direct" | "purchase" | "x402" | "pool";
  at?: number;
};
type Backend = {
  mode: "live" | "demo";
  about(): Record<string, unknown>;
  signerOnline(): Promise<boolean>;
  payments(): Row[];
  chain(): Promise<Chain>;
  wallet(): Promise<Pick<Kleidi, "check" | "pay" | "fetch"> | LocalKleidi>;
  units(amount: string): bigint;
  settle?(): Promise<unknown>;
  setFrozen?(frozen: boolean): void;
  /** Read the wallet files again after an owner action changed them. */
  reload?(): void;
};

function secretsPath() {
  return dataDir(projectRoot());
}

function purchaseUrl(purchase?: string): string | undefined {
  try {
    return purchase ? JSON.parse(purchase).url : undefined;
  } catch {
    return undefined;
  }
}

/** Newest first. Payments from before times were recorded stay in the order they were made. */
function newestFirst(rows: Row[]) {
  return rows.reverse().sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
}

function liveBackend(): Backend {
  const secrets = secretsPath();
  const state = () => JSON.parse(readFileSync(join(secrets, "wallet.json"), "utf8"));
  let loaded: { stamp: number; wallet: Kleidi } | undefined;
  const wallet = async () => {
    // The owner may change the recipient list from a terminal while the page is open.
    const stamp = statSync(join(secrets, "wallet.json")).mtimeMs;
    if (loaded?.stamp !== stamp) loaded = { stamp, wallet: await Kleidi.load() };
    return loaded.wallet;
  };
  const symbol = () => {
    const { token, network } = state();
    const net = resolveNetwork({ network });
    if (token === Asset.native().contractId(net.passphrase)) return "XLM";
    try {
      return token === tokenAddress("usdc", net.name) ? "USDC" : null;
    } catch {
      return null;
    }
  };
  return {
    mode: "live",
    about() {
      const saved = state();
      return {
        network: saved.network ?? "testnet",
        vault: saved.vaultAddress,
        symbol: symbol(),
        recipients: saved.recipients ?? [saved.recipient],
        pool: saved.poolAddress ?? null,
      };
    },
    async signerOnline() {
      try {
        const token = readFileSync(join(secrets, "signer.token"), "utf8").trim();
        const res = await fetch(`${state().signerUrl ?? "http://127.0.0.1:8787"}/health`, {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(2000),
        });
        const body = (await res.json()) as { vault?: string };
        return res.ok && body.vault === state().vaultAddress;
      } catch {
        return false;
      }
    },
    payments() {
      const records = Object.values(readJson<Record<string, any>>(join(secrets, "signer", "records.json"), {}));
      // Each payment names the key that follows it, which is how the key it used is known.
      const keys = new Map(records.map((rec) => [`${rec.laneId}:${rec.step + 1}`, rec.nextKeyHash]));
      return newestFirst(
        records.map((rec) => {
          const url = purchaseUrl(rec.purchase);
          return {
            requestId: rec.requestId,
            to: rec.to,
            amount: rec.amount,
            status: rec.status,
            laneId: rec.laneId,
            step: rec.step,
            keyHash: keys.get(`${rec.laneId}:${rec.step}`),
            txHash: rec.txHash,
            url,
            kind: rec.commitmentHex ? "pool" : rec.handedOver ? "x402" : url ? "purchase" : "direct",
            at: rec.confirmedAt ?? rec.createdAt,
          };
        }),
      );
    },
    async chain() {
      const current = await wallet();
      const { recoveryWaiting } = await import("./chain.ts");
      const [status, lanes, spent, recovering] = await Promise.all([
        current.status(),
        current.lanes(),
        current.spentLastDay(),
        recoveryWaiting(state()),
      ]);
      return {
        frozen: status.frozen,
        recovering,
        balance: String(status.balance),
        maxPayment: String(status.max_payment),
        dailyLimit: String(status.daily_limit),
        spent: String(spent),
        lanes: lanes.map((lane) => ({ ...lane, budget: String(lane.budget), spentToday: String(lane.spentToday) })),
      };
    },
    wallet,
    units: (amount) => (symbol() ? xlm(amount) : BigInt(amount)),
    settle: async () => (await wallet()).recoverPending(),
    reload: () => (loaded = undefined),
  };
}

const DEMO_SHOPS = ["weather-api", "research-shop", "image-studio"];

async function demoBackend(network: LocalNetwork): Promise<Backend> {
  const wallet = new LocalKleidi({ recipients: DEMO_SHOPS, network, balance: xlm("250") });
  const rows: Row[] = [];
  const key = (step: number) => createHash("sha256").update(`kleidi-demo-key-${step}`).digest("hex");
  // Keep a list of what was paid, because the pretend wallet has no signer to ask.
  const pay = wallet.pay.bind(wallet);
  let frozen = false;
  wallet.pay = async (opts) => {
    const paid = await pay(opts);
    const url = purchaseUrl(opts.purchase);
    rows.push({
      requestId: paid.requestId,
      to: opts.to,
      amount: opts.amount.toString(),
      status: "confirmed",
      laneId: 0,
      step: paid.stepBefore,
      keyHash: key(paid.stepBefore),
      txHash: paid.hash,
      url,
      kind: url ? "purchase" : "direct",
      at: Date.now(),
    });
    return paid;
  };
  const samples: Array<[string, string, string, number]> = [
    ["research-shop", "1.25", "report-77", 322],
    ["weather-api", "0.1", "forecast-lagos", 141],
    ["image-studio", "0.8", "cover-draft-2", 58],
    ["weather-api", "0.1", "forecast-accra", 12],
  ];
  for (const [to, amount, requestId, minutesAgo] of samples) {
    await wallet.pay({ to, amount: xlm(amount), requestId });
    rows.at(-1)!.at = Date.now() - minutesAgo * 60_000;
  }
  return {
    mode: "demo",
    about: () => ({ network: "demo", vault: null, symbol: "XLM", recipients: DEMO_SHOPS, pool: null }),
    signerOnline: async () => true,
    payments: () => newestFirst([...rows]),
    async chain() {
      const status = await wallet.status();
      const day = Date.now() - 86_400_000;
      const spent = rows.filter((row) => row.at! > day).reduce((sum, row) => sum + BigInt(row.amount), 0n).toString();
      const step = Number(status.lane0_step);
      return {
        frozen,
        recovering: false,
        balance: status.balance,
        maxPayment: status.max_payment.toString(),
        dailyLimit: status.daily_limit.toString(),
        spent,
        lanes: [{ laneId: 0, step, keyHash: key(step), budget: status.daily_limit.toString(), spentToday: spent }],
      };
    },
    wallet: async () => wallet,
    units: xlm,
    setFrozen(value) {
      frozen = value;
      wallet.setFrozen(value);
    },
  };
}

function shellQuote(value: string) {
  return /^[\w./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}

/** A wallet whose setup stopped halfway is not ready. Creating it again carries on. */
function walletReady() {
  const path = join(secretsPath(), "wallet.json");
  return existsSync(path) && !readJson<{ setup?: unknown }>(path, {}).setup;
}

/** The usual signer port, or any free one if another wallet's signer is using it. */
async function freePort(): Promise<number> {
  for (const wanted of [8787, 0]) {
    const probe = createServer();
    const port = await new Promise<number | null>((done) => {
      probe.once("error", () => done(null));
      probe.listen(wanted, "127.0.0.1", () => done((probe.address() as { port: number }).port));
    });
    if (port === null) continue;
    await new Promise((done) => probe.close(done));
    return port;
  }
  throw new Error("no free port for the signer");
}

/** How to run Kleidi from here, so the page can show commands that work as they are. */
function setup() {
  const installed = HERE.split(/[\\/]/).includes("node_modules");
  const root = join(HERE, "..", "..", "..");
  // A copied command must act on the wallet this page shows, whatever folder it is run from.
  const env: Record<string, string> = process.env.KLEIDI_DATA_DIR
    ? { KLEIDI_DATA_DIR: resolve(process.env.KLEIDI_DATA_DIR) }
    : { KLEIDI_HOME: resolve(projectRoot()) };
  const prefix = Object.entries(env).map(([name, value]) => `${name}=${shellQuote(value)}`).join(" ");
  const custom = process.env.KLEIDI_DATA_DIR || process.env.KLEIDI_HOME;
  return {
    installed,
    root: installed ? null : root,
    env: prefix,
    hasWallet: walletReady(),
    folder: resolve(secretsPath()),
    cli: `${custom ? `${prefix} ` : ""}${installed ? "npx kleidi" : "npm run cli --"}`,
    mcp: {
      command: installed ? "npx" : "npm",
      args: installed ? ["--no", "kleidi-mcp"] : ["--prefix", root, "run", "--silent", "mcp"],
      env,
    },
  };
}

function failure(err: any) {
  return {
    error: {
      code: err?.code ?? "UNKNOWN",
      message: err?.message ?? String(err),
      hint: err?.hint,
      requestId: err?.requestId,
    },
  };
}

async function readBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("request body too large");
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  if (!body || typeof body !== "object") throw new Error("expected a JSON object");
  return body;
}

function text(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name} is missing`);
  return value.trim();
}

export async function startUi(opts: { port?: number; demo?: boolean; open?: (url: string) => void } = {}) {
  const token = randomBytes(24).toString("hex");
  const demoNetwork = new LocalNetwork();
  const demo = await demoBackend(demoNetwork);
  let live: Backend | undefined;
  /** Set while the page is creating a wallet: what it is doing now. */
  let creating: string | undefined;
  /** One-time tickets that open the page, so the real key never appears in a command. */
  const tickets = new Map<string, number>();
  type Ask = Omit<Change, "run"> & { id: string; at: number; state: "waiting" | "working" | "done" | "refused" | "failed"; run: Change["run"]; result?: unknown; error?: unknown };
  /** The latest request from the website. There is only one at a time. */
  let ask: Ask | undefined;
  /** Owner actions run one by one, because each uses the vault's next number. */
  let changing = false;
  let cache: { from: Backend; at: number; chain: Promise<Chain> } | undefined;

  const backend = () => {
    if (opts.demo || creating || !walletReady()) return demo;
    return (live ??= liveBackend());
  };
  /** The public Stellar server is slow and limits requests, so several page loads share one read. */
  const chain = (fresh: boolean) => {
    const from = backend();
    if (from.mode === "demo") return from.chain();
    if (!cache || cache.from !== from || fresh || Date.now() - cache.at > CHAIN_CACHE_MS) {
      const entry = { from, at: Date.now(), chain: from.chain() };
      entry.chain.catch(() => {
        if (cache === entry) cache = undefined;
      });
      cache = entry;
    }
    return cache.chain;
  };

  const buy = async (body: any) => {
    const current = backend();
    const url = new URL(text(body.url, "URL"));
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("the URL must start with http or https");
    const requestId = text(body.requestId, "requestId");
    const res = await (await current.wallet()).fetch(url.href, {
      maxPrice: current.units(text(body.maxPrice, "maximum price")),
      requestId,
    });
    const reply = await res.text();
    const paid = current.payments().find((row) => row.requestId === requestId);
    return {
      requestId,
      status: res.status,
      contentType: res.headers.get("content-type"),
      body: reply.slice(0, MAX_REPLY),
      truncated: reply.length > MAX_REPLY,
      txHash: paid?.txHash,
      amount: paid?.amount,
    };
  };

  const describe = (body: any) => {
    const current = backend();
    if (current.mode === "demo") throw new Error("this is a demo wallet; create your own first");
    const { symbol, recipients, pool } = current.about() as { symbol: string | null; recipients: string[]; pool: string | null };
    return readChange(body.action, body, {
      units: current.units,
      show: (units) => `${symbol ? Number(units) / 1e7 : units} ${symbol ?? "units"}`,
      now: async () => {
        const now = await chain(true);
        return { ...now, recipients: [...new Set([...recipients, ...(pool ? [pool] : [])])], pool, lanes: now.lanes.map((lane) => lane.laneId) };
      },
      fetch: buy,
    });
  };
  const apply = async (change: Pick<Change, "run">) => {
    if (changing) throw new Error("another change is still running; wait for it to finish");
    changing = true;
    try {
      return await change.run();
    } finally {
      changing = false;
      live?.reload?.();
      cache = undefined;
    }
  };
  const currentAsk = () => {
    if (ask?.state === "waiting" && Date.now() - ask.at > ASK_MS) ask.state = "refused";
    return ask;
  };
  const aboutAsk = (item = currentAsk()) => item && { id: item.id, title: item.title, lines: item.lines, state: item.state, error: item.error, result: item.result };

  const actions: Record<string, (body: any) => Promise<unknown>> = {
    "GET /api/wallet": async () => {
      const current = backend();
      return {
        mode: current.mode,
        ...current.about(),
        signerOnline: await current.signerOnline(),
        payments: current.payments().slice(0, 200),
        can: current.mode === "demo" ? { owner: false, guardians: false } : keysHere(secretsPath()),
        ask: aboutAsk(),
        web: { site: SITE.href, links: walletReady() ? linkCount(secretsPath()) : 0 },
        setup: { ...setup(), creating, canCreate: !opts.demo && !creating && !walletReady() },
      };
    },
    "GET /api/chain": () => chain(false),
    "POST /api/refresh": () => chain(true),
    "POST /api/check": async (body) => {
      const current = backend();
      await (await current.wallet()).check({
        to: text(body.to, "recipient"),
        amount: current.units(text(body.amount, "amount")),
      });
      return { ok: true };
    },
    "POST /api/pay": async (body) => {
      const current = backend();
      const paid = await (await current.wallet()).pay({
        to: text(body.to, "recipient"),
        amount: current.units(text(body.amount, "amount")),
        requestId: text(body.requestId, "requestId"),
      });
      return { requestId: paid.requestId, txHash: paid.hash, laneId: paid.laneId, step: paid.stepBefore };
    },
    "POST /api/fetch": buy,
    "POST /api/settle": async () => (await backend().settle?.()) ?? { recovered: false },
    "POST /api/create": async () => {
      if (opts.demo) throw new Error("start the dashboard without --demo to create a wallet");
      if (creating) throw new Error("the wallet is already being created");
      if (walletReady()) throw new Error("this folder already has a wallet");
      creating = "Starting";
      try {
        const { init } = await import("./init.ts");
        await init({
          recipients: [],
          maxPayment: xlm("5"),
          dailyLimit: xlm("20"),
          recoveryDelay: 15,
          lanes: 1,
          port: await freePort(),
          log: (message) => (creating = message),
        });
        creating = "Starting the signer";
        const { startSigner } = await import("./process.ts");
        // The wallet is ready even if this fails. The page then offers to start the signer.
        await startSigner().catch(() => undefined);
      } finally {
        creating = undefined;
      }
      return { ok: true };
    },
    /** Run an owner action straight away. Only for this page. */
    "POST /api/change": async (body) => apply(await describe(body)),
    /** The website asks for an owner action. Nothing happens until someone approves it here. */
    "POST /api/ask": async (body) => {
      if (body.action === "freeze") {
        // Stopping payments is always safe, and may be urgent.
        await apply(await describe(body));
        return { state: "done" };
      }
      const change = await describe(body);
      if (["waiting", "working"].includes(currentAsk()?.state ?? "")) throw new Error("another request is still open on your computer");
      ask = { ...change, id: randomBytes(12).toString("hex"), at: Date.now(), state: "waiting" };
      opts.open?.(ticketUrl());
      return aboutAsk();
    },
    "POST /api/asked": async (body) => {
      const item = currentAsk();
      if (!item || item.id !== body.id) throw new Error("that request is no longer open");
      if (body.cancel === true && item.state === "waiting") item.state = "refused";
      return aboutAsk(item);
    },
    /** The click on this page. */
    "POST /api/answer": async (body) => {
      const item = currentAsk();
      if (!item || item.id !== body.id || item.state !== "waiting") throw new Error("that request is no longer open");
      if (body.approve !== true) {
        item.state = "refused";
        return aboutAsk(item);
      }
      item.state = "working";
      try {
        item.result = await apply(item);
        item.state = "done";
      } catch (err) {
        item.state = "failed";
        item.error = failure(err).error;
      }
      return aboutAsk(item);
    },
    "POST /api/link": async () => {
      if (backend().mode === "demo") throw new Error("create a wallet first");
      return { url: addLink(secretsPath(), (server.address() as { port: number }).port) };
    },
    "POST /api/unlink": async (body) => {
      removeLinks(secretsPath(), body.webKey);
      return { ok: true };
    },
    "POST /api/signer": async (body) => {
      if (backend().mode === "demo") return { running: true };
      const { startSigner, stopSigner } = await import("./process.ts");
      if (body.stop === true) return stopSigner();
      await startSigner();
      return { running: true };
    },
    "POST /api/demo-freeze": async (body) => {
      const current = backend();
      if (!current.setFrozen) throw new Error("only the owner can freeze a real vault");
      current.setFrozen(body.frozen === true);
      return { ok: true };
    },
  };

  const demoShop = requirePayment({ price: xlm("0.1"), recipient: "weather-api", network: demoNetwork });
  const port = opts.port ?? 4747;

  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body, (_, value) => (typeof value === "bigint" ? value.toString() : value)));
  };

  const server = createServer(async (req, res) => {
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader(
      "content-security-policy",
      "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    );
    try {
      // Another site can point its own name at this computer. Its requests carry that name.
      const actualPort = (server.address() as { port: number }).port;
      if (![`127.0.0.1:${actualPort}`, `localhost:${actualPort}`].includes(req.headers.host ?? "")) {
        return send(res, 403, { error: { code: "FORBIDDEN", message: "open the page with the link from the terminal" } });
      }
      const path = new URL(req.url ?? "/", "http://localhost").pathname;
      if (path === "/api/open" && req.method === "POST") {
        const { ticket } = await readBody(req);
        const until = tickets.get(ticket);
        tickets.delete(ticket);
        if (!until || until < Date.now()) {
          return send(res, 401, { error: { code: "LOCKED", message: "open the page with the link from the terminal" } });
        }
        return send(res, 200, { key: token });
      }
      if (path.startsWith("/api/")) {
        const webKey = req.headers["x-kleidi-web"];
        const asksToConnect = req.method === "OPTIONS" && req.headers.origin === SITE.origin;
        if (webKey !== undefined || asksToConnect) {
          // Other websites get no permission to read the answer, and their requests are refused.
          if (req.headers.origin !== SITE.origin) return send(res, 403, { error: { code: "FORBIDDEN", message: "this website cannot connect" } });
          res.setHeader("access-control-allow-origin", SITE.origin);
          res.setHeader("vary", "origin");
          if (asksToConnect) {
            res.writeHead(204, {
              "access-control-allow-methods": "GET, POST",
              "access-control-allow-headers": "content-type, x-kleidi-web",
              "access-control-allow-private-network": "true",
              "access-control-max-age": "600",
            });
            return res.end();
          }
          if (backend().mode === "demo" || !knownLink(secretsPath(), webKey)) {
            return send(res, 401, { error: { code: "NOT_CONNECTED", message: "connect this website again from your dashboard" } });
          }
          const name = `${req.method} ${path}`;
          if (!FROM_WEB.has(name)) return send(res, 403, { error: { code: "FORBIDDEN", message: "this must be done on your computer" } });
          try {
            const result: any = await actions[name]!(req.method === "POST" ? { ...(await readBody(req)), webKey } : {});
            // Folder names and commands are nobody else's business.
            if (name === "GET /api/wallet") delete result.setup;
            return send(res, 200, result);
          } catch (err) {
            return send(res, 400, failure(err));
          }
        }
        const given = Buffer.from(String(req.headers["x-kleidi-ui"] ?? ""));
        const expected = Buffer.from(token);
        if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
          return send(res, 401, { error: { code: "LOCKED", message: "open the page with the link from the terminal" } });
        }
        const key = `${req.method} ${path}`;
        const action = Object.hasOwn(actions, key) ? actions[key] : undefined;
        if (!action) return send(res, 404, { error: { code: "NOT_FOUND", message: "not found" } });
        try {
          return send(res, 200, await action(req.method === "POST" ? await readBody(req) : {}));
        } catch (err) {
          return send(res, 400, failure(err));
        }
      }
      if (path === "/demo/forecast" && backend().mode === "demo") {
        return demoShop(req, res, () => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ city: "Lagos", sky: "clear", high: 31, low: 24, note: "Sample data" }));
        });
      }
      const name = path === "/" ? "index.html" : path.slice(1);
      if (req.method !== "GET" || !PAGES.includes(name)) return send(res, 404, { error: { code: "NOT_FOUND", message: "not found" } });
      res.writeHead(200, { "content-type": TYPES[extname(name)]!, "cache-control": "no-cache" });
      return res.end(readFileSync(join(FILES, name)));
    } catch (err) {
      if (!res.headersSent) return send(res, 500, failure(err));
      res.end();
    }
  });
  const listen = (wanted: number) =>
    new Promise<void>((listening, reject) => {
      server.once("error", reject);
      server.listen(wanted, "127.0.0.1", () => {
        server.off("error", reject);
        listening();
      });
    });
  await listen(port).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== "EADDRINUSE") throw err;
    if (opts.port !== undefined) throw new Error(`port ${port} is in use; choose another with --port`);
    // Often another dashboard, for a different wallet. Any free port will do.
    return listen(0);
  });
  const { port: actual } = server.address() as { port: number };
  // The part after # is never sent to a server or written to a log.
  const base = `http://127.0.0.1:${actual}/`;
  const ticketUrl = () => {
    const ticket = randomBytes(24).toString("hex");
    tickets.set(ticket, Date.now() + 60_000);
    return `${base}#open=${ticket}`;
  };
  return { server, token, demo: backend().mode === "demo", url: `${base}#key=${token}`, ticketUrl };
}
