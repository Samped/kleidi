// The Kleidi dashboard. No framework and no build step: this file is what runs.
// Text from the wallet, sellers and the network only ever goes in as text, never as HTML.

import { changeLines, controlsView } from "./controls.js";
import { keySvg, miniKey } from "./key.js";
import { ago, busy, copy, field, formatAmount, h, newId, parseAmount, short, toast } from "./shared.js";

const $ = (id) => document.getElementById(id);
const main = $("main");

// ---------- access ----------

/** The terminal link carries the access key after #. Keep it for this tab and clear the address bar. */
async function takeKey() {
  // The browser was opened with a ticket that works once. Trade it for the key.
  const ticket = /^#open=([0-9a-f]+)$/.exec(location.hash)?.[1];
  if (ticket) {
    history.replaceState(null, "", "#wallet");
    const data = await api("open", { ticket }).catch(() => null);
    if (data) sessionStorage.setItem("kleidi-key", data.key);
    return;
  }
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

const amount = (raw) => formatAmount(raw, wallet.symbol);
const parse = (text) => parseAmount(text, wallet.symbol);
const copyButton = (label, text, name, cls = "btn") =>
  h("button", { type: "button", class: cls, onclick: () => copy(typeof text === "function" ? text() : text, name) }, label);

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
  const online = h("button", { type: "button", class: "btn", onclick: () => busy(online, "Opening", async () => {
    const { url } = await api("link", {});
    location.href = url;
  }) }, "Link to my online account");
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
    keyText.textContent = `Key ${lane.step + 1} ${next}. After that it never works again, even if someone steals it. That is the Enigma principle.`;
  };
  const update = () => {
    // Follow the lane that just paid, so its new key is the one on show.
    const fresh = seen && wallet.payments.find((pay) => !seen.has(pay.requestId));
    if (fresh) shownLane = fresh.laneId;
    if (vaultShown !== wallet.vault) {
      vaultShown = wallet.vault;
      vaultRow.replaceChildren(...(wallet.vault
        ? [h("span", { class: "mono" }, short(wallet.vault)), copyButton("Copy address", wallet.vault, "Vault address", "btn"), online]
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
  const real = !setup.hasWallet && h("li", {}, h("h3", {}, "Create your wallet"), h("p", {}, "Use the button at the top of this page, or run this. It makes the keys, sets up a vault on Stellar testnet and adds test money."),
    code("Terminal", `${setup.cli} init`));
  const install = (names) => setup.installed
    ? h("li", {}, h("h3", {}, "Install"), code("Terminal", `npm install ${names}`))
    : h("li", {}, h("h3", {}, "Work inside this repository"), h("p", {}, "This dashboard runs from the source code. Save your file anywhere in this folder and the packages will be found. In your own project, install them from npm."), code("Folder", setup.root));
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
  if (wallet.mode === "demo") return demoRules();
  // The rules come from Stellar, so there is nothing to show until they have been read.
  if (!chain) {
    const el = h("p", { class: "loading" }, "Reading your rules from Stellar");
    return { el, update: () => chain && (delete views.rules, (shown = undefined), render()) };
  }
  return controlsView({
    state: () => chain && { ...chain, symbol: wallet.symbol, recipients: wallet.recipients, pool: wallet.pool },
    can: () => wallet.can,
    change: async (action, body) => {
      const done = await api("change", { action, ...body });
      await refresh(true);
      return done?.readyAt ? `Started. Press “Replace the keys” again after ${new Date(done.readyAt).toLocaleString()} to finish.` : "Done. The vault now follows this.";
    },
  });
}

function demoRules() {
  const freeze = h("button", { type: "button", class: "btn", onclick: () => busy(freeze, "Working", async () => {
    await api("demo-freeze", { frozen: !chain.frozen });
    await refresh(true);
  }) });
  const facts = h("div");
  const el = h("div", { class: "band" }, h("div", { class: "wrap" },
    h("div", { class: "intro" }, h("h1", {}, "The rules your agent can’t break"),
      h("p", { class: "soft" }, "The vault enforces these on every payment. Create your own wallet to change them here.")),
    h("div", { class: "work" }, facts, h("div", { class: "rules" }, h("h2", {}, "Try freezing the demo"), h("p", {}, "Then make a payment and see what your agent would see."), h("div", {}, freeze)))));
  const update = () => {
    freeze.textContent = chain?.frozen ? "Unfreeze" : "Freeze the wallet";
    if (chain) facts.replaceChildren(changeLines([["Most in one payment", `${amount(chain.maxPayment)} ${units()}`], ["Most in 24 hours", `${amount(chain.dailyLimit)} ${units()}`], ["Can pay", wallet.recipients.join(", ")]]));
  };
  update();
  return { el, update };
}

// ---------- page ----------

let createError;
async function createWallet(event) {
  event.target.disabled = true;
  createError = undefined;
  const made = api("create", {});
  const watch = setInterval(refreshWallet, 1000);
  try {
    await made;
    toast("Your wallet is ready");
  } catch (err) {
    createError = err;
  } finally {
    clearInterval(watch);
    await refresh(true);
  }
}

/** The website asked for something that needs a person to say yes. */
function approval(ask) {
  const problem = h("p", { class: "warn", role: "alert" });
  const answer = (button, approve, label) => busy(button, label, async () => {
    const done = await api("answer", { id: ask.id, approve });
    if (done.state === "failed") throw done.error;
    toast(approve ? "Done. You can go back to the website" : "Refused. Nothing was changed");
    await refresh(true);
  }, (err) => { problem.textContent = `${err.message} ${err.hint ?? ""}`; });
  const yes = h("button", { type: "button", class: "btn main", onclick: () => { no.disabled = true; answer(yes, true, "Working"); } }, "Approve");
  const no = h("button", { type: "button", class: "btn", onclick: () => { yes.disabled = true; answer(no, false, "Refusing"); } }, "Refuse");
  return h("section", { class: "approve", "aria-label": "Approve a change" }, h("div", { class: "wrap" },
    h("h2", {}, `${ask.title}?`),
    h("p", { class: "soft" }, `Asked for by ${new URL(wallet.web.site).host}. If this wasn’t you, refuse it.`),
    changeLines(ask.lines), problem, h("div", { class: "row" }, yes, no)));
}

let noticesShown;
function notices() {
  const list = [];
  if (lastError) {
    list.push(h("div", { class: "notice bad" }, h("p", {}, `${lastError.message} ${lastError.hint ?? ""}`)));
  } else if (wallet) {
    if (wallet.mode === "demo") {
      list.push(h("div", { class: "notice" }, h("p", {}, wallet.setup.creating ? `Creating your wallet. ${wallet.setup.creating}. This takes a minute or two.`
        : wallet.setup.canCreate ? `This is a demo wallet with sample payments. Create your own to see your balance, payments and keys here. It is free, uses test money, and saves its keys in ${wallet.setup.folder}.`
          : "Demo wallet with sample payments. No real money moves. Start the dashboard without --demo to use your own."),
        wallet.setup.canCreate && h("button", { type: "button", class: "btn main", onclick: createWallet }, createError ? "Try again" : "Create my wallet")));
      if (createError) list.push(h("div", { class: "notice bad" }, h("p", {}, `The wallet is not finished. ${createError.message} Trying again carries on from there.`)));
    }
    if (wallet.ask?.state === "waiting") list.unshift(approval(wallet.ask));
    if (!wallet.signerOnline) {
      const start = h("button", { type: "button", class: "btn", onclick: () => busy(start, "Starting", async () => { await api("signer", {}); await refresh(true); }) }, "Start the signer");
      list.push(h("div", { class: "notice" }, h("p", {}, "The signer is off, so nothing can be paid. It is the program that holds your payment keys."), start));
    }
    if (chainError) list.push(h("div", { class: "notice" }, h("p", {}, `${chainError.message} ${chainError.hint ?? ""} ${chain ? "Amounts may be out of date." : ""}`)));
  }
  const text = list.map((item) => item.textContent).join("|");
  // Leave a working button alone while nothing has changed.
  if (text.replace("Starting", "Start the signer") === noticesShown) return;
  if (document.querySelector(".approve .btn:disabled") && wallet?.ask?.state === "working") return;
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

addEventListener("hashchange", async () => {
  if (/^#(key|open)=/.test(location.hash)) {
    await takeKey();
    refresh();
  } else render();
});
await takeKey();
refresh();
// Payments are read from this computer, so they can be checked often. Stellar is asked less.
setInterval(() => document.hidden || refreshWallet(), 4000);
setInterval(() => document.hidden || refreshChain(false), 20_000);
document.addEventListener("visibilitychange", () => document.hidden || refresh());
