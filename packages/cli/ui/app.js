// The Kleidi dashboard. No framework and no build step: this file is what runs.
// Text from the wallet, sellers and the network only ever goes in as text, never as HTML.

const $ = (id) => document.getElementById(id);
const main = $("main");
const SVG = "http://www.w3.org/2000/svg";

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith("on")) el.addEventListener(name.slice(2), value);
    else if (name === "value") el.value = value;
    else el.setAttribute(name, value === true ? "" : value);
  }
  el.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return el;
}

// ---------- access ----------

/** The terminal link carries the access key after #. Keep it for this tab and clear the address bar. */
function takeKey() {
  const match = /^#key=([0-9a-f]+)$/.exec(location.hash);
  if (!match) return;
  sessionStorage.setItem("kleidi-key", match[1]);
  history.replaceState(null, "", "#wallet");
}

async function api(path, body) {
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method: body ? "POST" : "GET",
      headers: { "x-kleidi-ui": sessionStorage.getItem("kleidi-key") ?? "", "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw { code: "DASHBOARD_OFFLINE", message: "The dashboard has stopped.", hint: "Start it again in your terminal, then open the new link." };
  }
  const data = await res.json();
  if (data?.error) throw data.error;
  return data;
}

// ---------- amounts, names and times ----------

let wallet; // from /api/wallet: local and quick
let chain; // from /api/chain: read from Stellar
let chainError;
let lastError;

const units = () => wallet.symbol ?? "units";

function amount(raw) {
  const value = BigInt(raw);
  if (!wallet.symbol) return value.toString();
  const whole = (value / 10_000_000n).toString().replace(/\B(?=(\d{3})+$)/g, ",");
  const part = (value % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
  return part ? `${whole}.${part.padEnd(2, "0")}` : whole;
}

/** What someone typed, in the smallest unit, or null if it is not an amount. */
function parse(text) {
  const match = (wallet.symbol ? /^(\d+)(?:\.(\d{1,7}))?$/ : /^(\d+)$/).exec(text.trim());
  if (!match) return null;
  if (!wallet.symbol) return BigInt(match[1]);
  return BigInt(match[1]) * 10_000_000n + BigInt((match[2] ?? "").padEnd(7, "0"));
}

const plain = (raw) => amount(raw).replaceAll(",", "");
const short = (text) => (/^[GC][A-Z2-7]{55}$/.test(text) ? `${text.slice(0, 5)}…${text.slice(-5)}` : text);
const isAddress = (text) => (wallet.mode === "demo" ? /^[a-z0-9-]{1,40}$/ : /^[GC][A-Z2-7]{55}$/).test(text);

function ago(time) {
  if (!time) return "Earlier";
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  return new Date(time).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

let toastTimer;
function toast(text) {
  $("toast").textContent = text;
  $("toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("show"), 1800);
}

async function copy(text, name) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${name} copied`);
  } catch {
    toast("Could not copy. Select the text instead");
  }
}

const copyButton = (label, text, name, cls = "btn") =>
  h("button", { type: "button", class: cls, onclick: () => copy(typeof text === "function" ? text() : text, name) }, label);

// ---------- keys, drawn from their real fingerprints ----------

const TEETH = 13;
const depths = (hash) => Array.from({ length: TEETH }, (_, i) => (hash ? parseInt(hash[i * 2], 16) / 15 : 0));

function blade(teeth) {
  let path = "M262 96H962L1000 134L962 168";
  let x = 950;
  for (const depth of [...teeth].reverse()) {
    const y = 168 + depth * 62;
    path += `L${x} ${y}H${x - 30}`;
    x -= 48;
  }
  return `${path}L300 186H262Z`;
}
const BOW = "M66 20H214Q264 20 264 70V196Q264 246 214 246H66Q16 246 16 196V70Q16 20 66 20ZM92 91A42 42 0 1 0 92 175A42 42 0 1 0 92 91Z";

function keySvg(hash, label) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "10 10 1000 262");
  if (label) {
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", label);
  } else svg.setAttribute("aria-hidden", "true");
  const add = (cls, d, move) => {
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("class", cls);
    path.setAttribute("fill-rule", "evenodd");
    if (move) path.setAttribute("transform", move);
    path.setAttribute("d", d);
    svg.append(path);
    return path;
  };
  const cast = "translate(20 26)";
  add("k-cast", BOW, cast);
  const castBlade = add("k-cast", blade(depths(hash)), cast);
  add("k-body", BOW);
  const bodyBlade = add("k-body", blade(depths(hash)));
  add("k-shade", "M262 126H940L956 138H262Z");
  add("k-shade", "M66 246Q16 246 16 196V184Q16 234 66 234H214Q264 234 264 184V196Q264 246 214 246Z");
  add("k-light", "M66 20H214Q264 20 264 70V78Q264 28 214 28H66Q16 28 16 78V70Q16 20 66 20ZM264 96H962L970 104H264Z");
  let now = depths(hash);
  /** Cut the next key: every tooth moves to its new depth. */
  svg.cut = (next) => {
    const from = now;
    const to = depths(next);
    const start = performance.now();
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const frame = (time) => {
      const t = calm ? 1 : Math.min(1, Math.max(0, (time - start) / 900));
      now = to.map((depth, i) => {
        const own = Math.min(1, Math.max(0, t * 2 - i / TEETH));
        return from[i] + (depth - from[i]) * (1 - (1 - own) ** 3);
      });
      const d = blade(now);
      bodyBlade.setAttribute("d", d);
      castBlade.setAttribute("d", d);
      if (t < 1) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  };
  return svg;
}

function miniKey(hash) {
  const svg = keySvg(hash);
  svg.setAttribute("class", hash ? "mini" : "mini blank");
  return svg;
}

// ---------- code ----------

function paint(source) {
  const out = [];
  let last = 0;
  const rule = /(\/\/[^\n]*|(?<=^|\n)#[^\n]*)|("(?:[^"\\\n]|\\.)*")|\b(import|from|const|await|new|export|return)\b/g;
  for (const match of source.matchAll(rule)) {
    out.push(source.slice(last, match.index));
    out.push(h("span", { class: match[1] ? "c" : match[2] ? "s" : "w" }, match[0]));
    last = match.index + match[0].length;
  }
  out.push(source.slice(last));
  return out;
}

function code(name, source) {
  let current = source;
  const pre = h("pre", { tabindex: "0" }, paint(source));
  const el = h("div", { class: "code" }, h("header", {}, h("span", {}, name), copyButton("Copy", () => current, name, "quiet")), pre);
  el.set = (next) => {
    current = next;
    pre.replaceChildren(...paint(next));
  };
  return el;
}

// ---------- wallet ----------

let shownLane = 0;

function walletView() {
  const balance = h("dd", { class: "balance" }, "…");
  const fill = h("i");
  const meter = h("div", { class: "meter" }, fill);
  const spent = h("p", {}, "Reading the vault from Stellar");
  const vaultRow = h("div", { class: "vault" });
  const keyArt = keySvg("", "The one-time key that signs the next payment");
  const keyText = h("p");
  const hero = h(
    "section",
    { class: "hero" },
    h("div", { class: "wrap" },
      h("div", {}, h("dl", {}, h("dt", {}, "Your agent’s wallet holds"), balance), meter, spent, vaultRow),
      h("div", { class: "keyart" }, keyArt, keyText)),
  );
  const list = h("ol");
  const settle = h("button", { type: "button", class: "btn", onclick: () => busy(settle, "Checking", async () => {
    const done = await api("settle", {});
    toast(done.recovered === false ? "Nothing new yet" : "Payments updated");
    await refresh(true);
  }) }, "Settle waiting payments");
  const lanes = h("ol", { class: "lanes" });
  const who = h("ul", { class: "who" });
  const el = h("div", {}, hero,
    h("div", { class: "band" }, h("div", { class: "wrap split" },
      h("section", {}, h("div", { class: "head" }, h("h2", {}, "Payments"), settle), list),
      h("div", { class: "side" },
        h("section", {}, h("div", { class: "head" }, h("h2", {}, "Can pay"), h("a", { href: "#rules" }, "Change")), who),
        h("section", {}, h("div", { class: "head" }, h("h2", {}, "Lanes")), h("p", { class: "soft" }, "Each lane makes one payment at a time, with its own keys."), lanes)))));

  let drawnKey;
  let seen;
  let vaultShown;
  let listShown;
  const showKey = () => {
    const lane = chain?.lanes.find((item) => item.laneId === shownLane) ?? chain?.lanes[0];
    if (!lane) return;
    if (drawnKey !== lane.keyHash) keyArt.cut(lane.keyHash);
    drawnKey = lane.keyHash;
    const next = chain.lanes.length > 1 ? `signs the next payment on lane ${lane.laneId}` : "signs the next payment";
    keyText.textContent = `Key ${lane.step + 1} ${next}. After that it never works again, even if someone steals it.`;
  };
  const update = () => {
    // Follow the lane that just paid, so its new key is the one on show.
    const fresh = seen && wallet.payments.find((pay) => !seen.has(pay.requestId));
    if (fresh) shownLane = fresh.laneId;
    if (vaultShown !== wallet.vault) {
      vaultShown = wallet.vault;
      vaultRow.replaceChildren(...(wallet.vault
        ? [h("span", { class: "mono" }, short(wallet.vault)), copyButton("Copy address", wallet.vault, "Vault address", "btn on-blue")]
        : []));
    }
    if (chain) {
      hero.classList.toggle("frozen", chain.frozen);
      balance.replaceChildren(amount(chain.balance), h("small", {}, units()));
      const used = BigInt(chain.dailyLimit) ? Number((BigInt(chain.spent) * 1000n) / BigInt(chain.dailyLimit)) / 10 : 0;
      fill.style.width = `${Math.min(100, used)}%`;
      spent.textContent = chain.frozen
        ? "Frozen by the owner. No payment can leave this vault."
        : `${amount(chain.spent)} of ${amount(chain.dailyLimit)} ${units()} spent in the last 24 hours. Up to ${amount(chain.maxPayment)} per payment.`;
      lanes.replaceChildren(...chain.lanes.map((lane) => h("li", {}, h("button", {
        type: "button", "aria-pressed": String(lane.laneId === shownLane),
        onclick: () => { shownLane = lane.laneId; update(); },
      }, miniKey(lane.keyHash), h("div", {}, h("h3", {}, `Lane ${lane.laneId}`),
        h("p", { class: "soft" }, `${amount(BigInt(lane.budget) - BigInt(lane.spentToday))} ${units()} left today`))))));
      showKey();
    } else if (chainError) {
      spent.textContent = "Could not read the vault from Stellar. Trying again soon.";
    }
    const version = JSON.stringify(wallet.payments.map((pay) => [pay.requestId, pay.status, ago(pay.at)]));
    if (listShown !== version) {
      listShown = version;
      const rows = wallet.payments.slice(0, 60).map((pay) => paymentRow(pay, seen && !seen.has(pay.requestId)));
      list.replaceChildren(...(rows.length ? rows : [h("li", { class: "empty" }, h("h3", {}, "No payments yet"),
        h("p", {}, "Make a small one to see how it works. The rules on the vault still apply."),
        h("a", { href: "#try" }, "Make the first payment"))]));
      seen = new Set(wallet.payments.map((pay) => pay.requestId));
    }
    settle.hidden = !wallet.payments.some((pay) => ["submitted", "pending"].includes(pay.status));
    who.replaceChildren(...wallet.recipients.map((to) => h("li", {}, h("span", { class: "mono", title: to }, short(to)),
      copyButton("Copy", to, "Address", "quiet"))));
  };
  return { el, update };
}

const STATES = { confirmed: "Paid", submitted: "Waiting", pending: "Waiting", failed: "Not paid" };

function paymentRow(pay, isNew) {
  let title = short(pay.to);
  if (pay.url) {
    try {
      const url = new URL(pay.url);
      title = url.host + url.pathname;
    } catch { /* keep the address */ }
  }
  const kind = { x402: "x402 purchase", purchase: "Purchase", pool: "Private pool deposit", direct: "Payment" }[pay.kind];
  const state = STATES[pay.status] ?? pay.status;
  const explorer = wallet.network === "testnet" && /^[0-9a-f]{64}$/i.test(pay.txHash ?? "") && pay.status === "confirmed";
  return h("li", { class: isNew ? "pay new" : "pay" }, miniKey(pay.keyHash),
    h("div", { class: "what" }, h("b", { title: pay.to }, title),
      h("span", { class: "sub", title: pay.requestId }, `${ago(pay.at)}. ${kind} ${pay.requestId}`)),
    h("span", { class: "amt" }, `${amount(pay.amount)} ${units()}`),
    h("span", { class: `state ${pay.status}` }, explorer
      ? h("a", { href: `https://stellar.expert/explorer/testnet/tx/${pay.txHash}`, target: "_blank", rel: "noreferrer", "aria-label": `${state}. See it on Stellar` }, state)
      : state));
}

// ---------- try it ----------

const newId = () => `try-${Array.from(crypto.getRandomValues(new Uint8Array(4)), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;

function field(label, hint, props) {
  const input = h("input", { type: "text", autocomplete: "off", spellcheck: "false", ...props });
  return { input, el: h("label", { for: props.id }, label, input, hint && h("span", {}, hint)) };
}

function tryView() {
  const demo = wallet.mode === "demo";
  let mode = "pay";
  const to = field("Pay to", null, { id: "to", class: "mono", value: wallet.recipients[0] ?? "" });
  const url = field("Address of the paid API", demo ? "This one runs inside the demo and costs 0.1 XLM." : "Any seller using x402 or @kleidi/seller. Its address must be on your approved list.",
    { id: "url", class: "mono", inputmode: "url", placeholder: "https://", value: demo ? `${location.origin}/demo/forecast` : "" });
  const sum = field(`Amount in ${units()}`, null, { id: "amount", inputmode: "decimal", value: wallet.symbol ? "0.1" : "" });
  const max = field(`Pay at most, in ${units()}`, "If the price is higher, nothing is paid.", { id: "max", inputmode: "decimal", value: wallet.symbol ? "0.1" : "" });
  const id = field("Request ID", "Your own name for this purchase. The same ID is never paid twice.", { id: "request", class: "mono", value: newId() });
  const chips = h("div", { class: "chips" }, wallet.recipients.slice(0, 6).map((address) =>
    h("button", { type: "button", title: address, onclick: () => { to.input.value = address; draw(); } }, short(address))),
    h("button", { type: "button", onclick: () => { to.input.value = demo ? "stranger" : "GBK7SNST2SCLXQBDRYFPK5X6XCOO23VUA4OIFZKQ4E765MG5L62SPNU2"; draw(); } }, "Someone not approved"));
  const payFields = h("div", { class: "rules" }, to.el, h("div"), chips);
  const go = h("button", { class: "btn main", type: "submit" });
  const check = h("button", { class: "btn", type: "button", onclick: () => run(check, "Checking", async () => {
    await api("check", { to: to.input.value, amount: sum.input.value });
    show("ok", "This payment would go through", h("p", {}, "Nothing was paid."));
  }) }, "Check only");
  const result = h("div", { "aria-live": "polite" });
  const sample = code("pay.js", "");
  const tabs = h("div", { class: "seg" }, [["pay", "Pay an address"], ["buy", "Buy from an API"]].map(([key, label]) =>
    h("button", { type: "button", "data-mode": key, onclick: () => { mode = key; result.replaceChildren(); draw(); } }, label)));
  const form = h("form", { novalidate: true, onsubmit: (event) => {
    event.preventDefault();
    const requestId = id.input.value.trim();
    run(go, mode === "pay" ? "Paying" : "Buying", async () => {
      if (mode === "pay") {
        const paid = await api("pay", { to: to.input.value, amount: sum.input.value, requestId });
        show("ok", `Paid ${sum.input.value} ${units()}`, h("p", {}, `Key ${paid.step + 1} on lane ${paid.laneId} signed it and is now used up.`), h("p", { class: "mono" }, paid.txHash));
      } else {
        const got = await api("fetch", { url: url.input.value, maxPrice: max.input.value, requestId });
        const fine = got.status < 400;
        show(fine ? "ok" : "bad", got.txHash ? `Paid ${amount(got.amount)} ${units()} and got status ${got.status}` : `Status ${got.status}. Nothing was paid`,
          h("pre", { tabindex: "0" }, got.body || "(empty reply)"), got.truncated && h("p", { class: "soft" }, "The reply is longer than shown."));
      }
      id.input.value = newId();
      draw();
    });
  } }, payFields, url.el, sum.el, max.el, id.el, h("div", { class: "row" }, go, check));

  function show(kind, title, ...rest) {
    result.replaceChildren(h("div", { class: `result ${kind}` }, h("h3", {}, title), ...rest.filter(Boolean)));
  }
  async function run(button, label, task) {
    result.replaceChildren();
    go.disabled = check.disabled = true;
    try {
      await busy(button, label, task, (err) => {
        const waiting = ["PENDING", "NOT_DELIVERED", "DASHBOARD_OFFLINE"].includes(err.code);
        show(waiting ? "wait" : "bad", err.code === "UNKNOWN" ? "That did not work" : err.code, h("p", {}, err.message), err.hint && h("p", {}, err.hint),
          waiting && h("p", {}, "Keep the same request ID when you try again, so you cannot pay twice."));
      });
    } finally {
      go.disabled = check.disabled = false;
      draw();
      refresh(true);
    }
  }
  function draw() {
    const buying = mode === "buy";
    for (const tab of tabs.children) tab.setAttribute("aria-pressed", String(tab.dataset.mode === mode));
    payFields.hidden = sum.el.hidden = check.hidden = buying;
    url.el.hidden = max.el.hidden = !buying;
    const typed = (buying ? max : sum).input;
    const value = parse(typed.value);
    typed.setAttribute("aria-invalid", String(value === null));
    if (!go.disabled) go.textContent = buying ? `Buy for up to ${typed.value || "0"} ${units()}` : `Pay ${typed.value || "0"} ${units()}`;
    const convert = wallet.symbol === "USDC" ? "usdc" : "xlm";
    const text = JSON.stringify;
    const money = wallet.symbol ? `${convert}(${text(typed.value.trim())})` : `${value ?? 0}n`;
    const names = wallet.symbol ? `, ${convert}` : "";
    // The demo shop only knows this page's demo wallet, so its address would not work in copied code.
    const target = demo && buying ? "https://api.example.com/data" : url.input.value.trim();
    const start = demo && !buying
      ? `import { LocalKleidi${names} } from "@kleidi/sdk";\n\n// A pretend wallet. Swap it for Kleidi.load() to use a real one.\nconst wallet = new LocalKleidi({\n  recipients: ${text(wallet.recipients).replaceAll(",", ", ")},\n});\n`
      : `import { Kleidi${names} } from "@kleidi/sdk";\n\nconst wallet = await Kleidi.load();\n`;
    sample.set(buying
      ? `${start}${demo ? "\n// Needs your own wallet, and the address of a real paid API." : ""}\nconst response = await wallet.fetch(${text(target)}, {\n  maxPrice: ${money},\n  requestId: ${text(id.input.value.trim())},\n});\nconsole.log(await response.text());\n`
      : `${start}\nconst payment = await wallet.pay({\n  to: ${text(to.input.value.trim())},\n  amount: ${money},\n  requestId: ${text(id.input.value.trim())},\n});\nconsole.log("paid", payment.hash);\n`);
  }
  form.addEventListener("input", draw);
  draw();
  const buyNote = demo ? "The demo wallet follows the same rules and moves no real money." : `This uses your real ${wallet.network} wallet. A payment takes about 10 seconds.`;
  return { el: h("div", { class: "band" }, h("div", { class: "wrap" },
    h("div", { class: "intro" }, h("h1", {}, "Make a payment, then take the code"), h("p", {}, `Fill in the form and the code follows along. ${buyNote}`)),
    h("div", { class: "work" }, h("div", {}, tabs, form), h("div", {}, sample, result)))), update() {} };
}

// ---------- connect ----------

function connectView() {
  const { setup } = wallet;
  const real = !setup.hasWallet && h("li", {}, h("h3", {}, "Create your wallet"), h("p", {}, "This makes the keys, sets up a vault on Stellar testnet and adds test money. It takes a minute or two."),
    code("Terminal", `${setup.cli} init`));
  const install = (names) => setup.installed
    ? h("li", {}, h("h3", {}, "Install"), code("Terminal", `npm install ${names}`))
    : h("li", {}, h("h3", {}, "Work inside this repository for now"), h("p", {}, "The packages are not on npm yet. Save your file anywhere in this folder and they will be found."), code("Folder", setup.root));
  const money = wallet.symbol === "USDC" ? "usdc" : "xlm";
  const first = wallet.mode === "live" ? wallet.recipients[0] : "G...";
  const guides = {
    "AI agent": [
      real,
      h("li", {}, h("h3", {}, "Add the wallet to your agent"), h("p", {}, "This works with any MCP client. For Claude Code, save it as .mcp.json in your project."),
        code(".mcp.json", JSON.stringify({ mcpServers: { kleidi: setup.mcp } }, null, 2))),
      h("li", {}, h("h3", {}, "Ask it to pay"), h("p", {}, "It gets four tools: see the wallet, check a payment, pay, and read a receipt. It has no tool to change your rules."),
        code("Message to your agent", `Check my Kleidi wallet, then pay 0.1 ${wallet.symbol ?? "XLM"} to ${wallet.mode === "live" ? first : "an address on my approved list"}. Use the request ID order-1001.`)),
      h("li", {}, h("h3", {}, "Keep the owner keys away from it"), h("p", {}, "An agent that can run commands or read files on this computer can also read your .secrets folder. Before the wallet matters to you, move the owner and guardian keys to another device.")),
    ],
    "Node.js": [
      real, install("@kleidi/sdk"),
      h("li", {}, h("h3", {}, "Pay"), code("pay.js", `import { Kleidi, ${money} } from "@kleidi/sdk";\n\nconst wallet = await Kleidi.load();\n\ntry {\n  const payment = await wallet.pay({\n    to: "${first}",\n    amount: ${money}("0.1"),\n    requestId: "order-1001", // the same ID is never paid twice\n  });\n  console.log("paid", payment.hash);\n} catch (err) {\n  console.error(err.code, err.message, err.hint);\n}\n`)),
      h("li", {}, h("h3", {}, "Or buy from a paid API"), code("buy.js", `import { Kleidi, ${money} } from "@kleidi/sdk";\n\nconst wallet = await Kleidi.load();\nconst response = await wallet.fetch("https://api.example.com/data", {\n  maxPrice: ${money}("0.1"),\n  requestId: "report-42",\n});\nconsole.log(await response.json());\n`)),
      h("li", {}, h("h3", {}, "Run it with this wallet"), code("Terminal", `${setup.env} node pay.js`)),
    ],
    "Charge for your API": [
      install("@kleidi/seller express"),
      h("li", {}, h("h3", {}, "Put a price on a route"), h("p", {}, "Kleidi wallets and x402 wallets can both pay it. Your server holds no keys, only the address that gets paid."),
        code("server.js", `import express from "express";\nimport { requirePayment, usdc } from "@kleidi/seller";\n\nconst app = express();\nconst paywall = requirePayment({\n  price: usdc("0.1"),\n  token: "usdc",\n  recipient: "G...", // your address\n});\n\napp.get("/data", paywall, (req, res) => {\n  res.json({ data: "paid content", transaction: req.payment.txHash });\n});\n\napp.listen(3000);\n`)),
      h("li", {}, h("h3", {}, "Before real buyers arrive"), h("p", {}, "Your address needs a USDC trustline. Set secret and store as well, so a restart does not lose a purchase. The sellers guide in docs shows how.")),
    ],
    "Unit tests": [
      install("@kleidi/sdk"),
      h("li", {}, h("h3", {}, "Use a pretend wallet"), h("p", {}, "It has the same methods and rules, and needs no keys or internet."),
        code("wallet.test.js", `import { LocalKleidi, xlm } from "@kleidi/sdk";\n\nconst wallet = new LocalKleidi({ recipients: ["shop"], maxPayment: xlm("1") });\n\nawait wallet.pay({ to: "shop", amount: xlm("0.5"), requestId: "a" }); // works\n\nwallet.setFrozen(true);\nawait wallet.pay({ to: "shop", amount: xlm("0.5") }); // throws FROZEN\n`)),
    ],
  };
  const steps = h("ol", { class: "steps" });
  const tabs = h("div", { class: "seg" }, Object.keys(guides).map((name) => h("button", { type: "button", onclick: () => pick(name) }, name)));
  const pick = (name) => {
    for (const tab of tabs.children) tab.setAttribute("aria-pressed", String(tab.textContent === name));
    steps.replaceChildren(...guides[name].filter(Boolean));
  };
  pick("AI agent");
  return { el: h("div", { class: "band" }, h("div", { class: "wrap" },
    h("div", { class: "intro" }, h("h1", {}, "Connect your code"), h("p", {}, "Everything here is filled in for this computer and this wallet. Copy it and run it.")),
    tabs, h("div", { class: "narrow" }, steps))), update() {} };
}

// ---------- rules ----------

function rulesView() {
  const demo = wallet.mode === "demo";
  const { cli } = wallet.setup;
  const max = field(`Most in one payment, in ${units()}`, null, { id: "rule-max", inputmode: "decimal" });
  const daily = field(`Most in 24 hours, in ${units()}`, null, { id: "rule-daily", inputmode: "decimal" });
  const list = h("div", { class: "rules" });
  const problem = h("p", { class: "warn", role: "alert" });
  const command = code("Terminal", "");
  command.classList.add("full");
  let addresses = [...new Set([...wallet.recipients, ...(wallet.pool ? [wallet.pool] : [])])];
  let filled = false;
  const drawList = () => list.replaceChildren(...addresses.map((address, i) => {
    const input = h("input", { class: "mono", "aria-label": `Approved address ${i + 1}`, value: address, spellcheck: "false", autocomplete: "off",
      oninput: () => { addresses[i] = input.value.trim(); draw(); } });
    return h("div", { class: "addr" }, input, h("button", { type: "button", class: "btn", "aria-label": `Remove address ${i + 1}`, onclick: () => { addresses.splice(i, 1); drawList(); draw(); } }, "Remove"));
  }));
  function draw() {
    const top = parse(max.input.value);
    const day = parse(daily.input.value);
    max.input.setAttribute("aria-invalid", String(filled && !top));
    daily.input.setAttribute("aria-invalid", String(filled && !day));
    [...list.querySelectorAll("input")].forEach((input) => input.setAttribute("aria-invalid", String(!isAddress(input.value.trim()))));
    const wrong = !filled ? "" : !top || !day ? "Enter both limits as amounts above zero."
      : top > day ? "One payment cannot be larger than the 24 hour limit."
      : !addresses.length ? "Keep at least one approved address."
      : addresses.some((address) => !isAddress(address)) ? "An address is not valid. Stellar addresses have 56 characters and start with G or C."
      : "";
    problem.textContent = wrong;
    command.hidden = !filled || !!wrong;
    if (!command.hidden) command.set(`${cli} set-policy ${top} ${day} ${[...new Set(addresses)].join(" ")}`);
  }
  const fill = () => {
    if (filled || !chain) return;
    max.input.value = plain(chain.maxPayment);
    daily.input.value = plain(chain.dailyLimit);
    filled = true;
    draw();
  };
  const freeze = h("button", { type: "button", class: "btn", onclick: () => busy(freeze, "Working", async () => {
    await api("demo-freeze", { frozen: !chain.frozen });
    await refresh(true);
  }) });
  const actions = [
    ["Stop all payments now", "Use this if you think an agent or key is compromised.", "freeze"],
    ["Allow payments again", "Only after you know it is safe.", "unfreeze"],
    ["Replace every key", "Two of the three guardians sign. Use it when the signer’s keys may have leaked.", "recover"],
    ["Add another lane", "Lets one more payment run at the same time.", `add-lane ${nextLane()}`],
  ];
  const form = h("form", { onsubmit: (event) => event.preventDefault() }, max.el, daily.el,
    h("div", { class: "rules" }, h("h3", {}, "Approved addresses"), list,
      h("div", {}, h("button", { type: "button", class: "btn", onclick: () => { addresses.push(""); drawList(); draw(); list.querySelector(".addr:last-child input").focus(); } }, "Add an address"))));
  form.addEventListener("input", draw);
  drawList();
  draw();
  fill();
  const el = h("div", { class: "band" }, h("div", { class: "wrap" },
    h("div", { class: "intro" }, h("h1", {}, "The rules your agent can’t break"),
      h("p", {}, "The vault on Stellar enforces these on every payment. Only the owner key can change them, so this page writes the command and you run it.")),
    h("div", { class: "work" }, form,
      h("div", { class: "rules" }, h("h2", {}, "Run this to apply"), problem, command,
        demo ? h("p", {}, "This is a demo wallet, so the command is only an example. Real addresses start with G or C.") : h("p", { class: "soft" }, `The new list replaces the old one. ${wallet.pool ? "It includes your private pool, so deposits keep working." : ""}`),
        demo && h("div", { class: "owner" }, h("h2", {}, "Try freezing the demo"), h("p", {}, "Then make a payment and see what your agent would see."), h("div", {}, freeze)),
        !demo && h("div", { class: "owner" }, h("h2", {}, "Owner actions"), h("ul", { class: "cmds" }, actions.map(([title, text, cmd]) =>
          h("li", {}, h("div", {}, h("h3", {}, title), h("p", { class: "soft" }, text), h("code", {}, `${cli} ${cmd}`)), copyButton("Copy", `${cli} ${cmd}`, "Command")))))))));
  const update = () => {
    fill();
    freeze.textContent = chain?.frozen ? "Unfreeze" : "Freeze the wallet";
  };
  update();
  return { el, update };
}

function nextLane() {
  const used = new Set((chain?.lanes ?? [{ laneId: 0 }]).map((lane) => lane.laneId));
  return [1, 2, 3, 4, 5, 6, 7].find((id) => !used.has(id)) ?? 7;
}

// ---------- page ----------

async function busy(button, label, task, onError) {
  const before = button.textContent;
  button.disabled = true;
  button.textContent = label;
  try {
    await task();
  } catch (err) {
    const known = err?.message ? err : { code: "UNKNOWN", message: String(err) };
    if (onError) onError(known);
    else toast(known.message);
  } finally {
    button.disabled = false;
    if (button.textContent === label) button.textContent = before;
  }
}

let noticesShown;
function notices() {
  const list = [];
  if (lastError) {
    list.push(h("div", { class: "notice bad" }, h("p", {}, `${lastError.message} ${lastError.hint ?? ""}`)));
  } else if (wallet) {
    if (wallet.mode === "demo") {
      list.push(h("div", { class: "notice" }, h("p", {}, "Demo wallet with sample payments. No real money moves. ", wallet.setup.hasWallet ? "Start the dashboard without --demo to see your own." : "For your own testnet wallet, run "),
        !wallet.setup.hasWallet && h("code", {}, `${wallet.setup.cli} init`), !wallet.setup.hasWallet && copyButton("Copy", `${wallet.setup.cli} init`, "Command")));
    }
    if (!wallet.signerOnline) {
      const start = h("button", { type: "button", class: "btn", onclick: () => busy(start, "Starting", async () => { await api("signer", {}); await refresh(true); }) }, "Start the signer");
      list.push(h("div", { class: "notice" }, h("p", {}, "The signer is off, so nothing can be paid. It is the program that holds your payment keys."), start));
    }
    if (chainError) list.push(h("div", { class: "notice" }, h("p", {}, `${chainError.message} ${chainError.hint ?? ""} ${chain ? "Amounts may be out of date." : ""}`)));
  }
  const text = list.map((item) => item.textContent).join("|");
  // Leave a working button alone while nothing has changed.
  if (text.replace("Starting", "Start the signer") === noticesShown) return;
  noticesShown = text;
  $("notices").replaceChildren(...list);
}

const VIEWS = { wallet: walletView, try: tryView, connect: connectView, rules: rulesView };
let views = {};
let viewsFor;
let shown;

function render() {
  notices();
  if (!wallet) {
    if (lastError) main.replaceChildren(h("div", { class: "band" }, h("div", { class: "wrap intro" }, h("h1", {}, "Open the link from your terminal"),
      h("p", {}, "The link holds the key to this page. Run the dashboard again if you closed that terminal."))));
    return;
  }
  // Build the pages again only if it is a different wallet, so half-filled forms survive a refresh.
  const same = JSON.stringify([wallet.mode, wallet.vault, wallet.recipients, wallet.setup.hasWallet]);
  if (viewsFor !== same) {
    views = {};
    shown = undefined;
    viewsFor = same;
  }
  const name = Object.hasOwn(VIEWS, location.hash.slice(1)) ? location.hash.slice(1) : "wallet";
  views[name] ??= VIEWS[name]();
  if (shown !== name) {
    main.replaceChildren(views[name].el);
    if (shown) scrollTo(0, 0);
    shown = name;
    document.title = { wallet: "Kleidi wallet", try: "Try Kleidi", connect: "Connect Kleidi", rules: "Kleidi rules" }[name];
    for (const link of document.querySelectorAll("nav a")) {
      if (link.hash === `#${name}`) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
  }
  views[name].update();
  $("network").textContent = wallet.mode === "demo" ? "Demo" : `Stellar ${wallet.network}. Test money only`;
}

async function refreshWallet() {
  try {
    const next = await api("wallet");
    if (wallet && (wallet.mode !== next.mode || wallet.vault !== next.vault)) chain = undefined;
    wallet = next;
    lastError = undefined;
  } catch (err) {
    lastError = err.code === "LOCKED" ? { ...err, message: "This page is locked.", hint: "" } : err;
  }
  render();
}

async function refreshChain(fresh) {
  if (lastError) return;
  try {
    chain = await (fresh ? api("refresh", {}) : api("chain"));
    chainError = undefined;
  } catch (err) {
    if (err.code !== "DASHBOARD_OFFLINE") chainError = err;
  }
  render();
}

async function refresh(fresh = false) {
  await refreshWallet();
  await refreshChain(fresh);
}

takeKey();
addEventListener("hashchange", () => {
  if (location.hash.startsWith("#key=")) {
    takeKey();
    refresh();
  } else render();
});
refresh();
// Payments are read from this computer, so they can be checked often. Stellar is asked less.
setInterval(() => document.hidden || refreshWallet(), 4000);
setInterval(() => document.hidden || refreshChain(false), 20_000);
document.addEventListener("visibilitychange", () => document.hidden || refresh());
