// The Kleidi web app: look at a vault from any browser. It holds no keys and cannot pay.
// Text from the network only ever goes in as text, never as HTML.

import { keySvg, miniKey } from "../key.js";
import { contractBytes, findTransfers, inTurn, loadProof, loadVault, range, windows } from "./chain.js";

const $ = (id) => document.getElementById(id);
const main = $("main");
const KEEP = 500;

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith("on")) el.addEventListener(name.slice(2), value);
    else el.setAttribute(name, value === true ? "" : value);
  }
  el.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return el;
}

// ---------- what this browser remembers ----------

const store = {
  get(name, fallback) {
    try {
      return JSON.parse(localStorage.getItem(name)) ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(name, value) {
    try {
      localStorage.setItem(name, JSON.stringify(value));
    } catch {}
  },
};
const recent = () => store.get("kleidi-vaults", []).filter((item) => contractBytes(item));

// ---------- small helpers ----------

const short = (text) => `${text.slice(0, 5)}…${text.slice(-5)}`;
const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

function amount(units, withSymbol = true) {
  if (!vault.symbol) return `${units} units`;
  const digits = String(units).padStart(8, "0");
  const part = digits.slice(-7).replace(/0+$/, "");
  const whole = digits.slice(0, -7).replace(/\B(?=(\d{3})+$)/g, ",");
  return `${whole}${part ? `.${part.padEnd(2, "0")}` : ""}${withSymbol ? ` ${vault.symbol}` : ""}`;
}

function ago(time) {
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

function copyButton(label, text, name, cls = "quiet") {
  return h("button", {
    type: "button", class: cls, "aria-label": `Copy ${name.toLowerCase()}`,
    onclick: () => navigator.clipboard.writeText(text).then(() => toast(`${name} copied`), () => toast("Could not copy. Select the text instead")),
  }, label);
}

const facts = (rows) => h("dl", { class: "facts" }, rows.filter(Boolean).map(([name, ...value]) => h("div", {}, h("dt", {}, name), h("dd", {}, value))));
const address = (text) => [h("span", { class: "mono" }, text), copyButton("Copy", text, "Address")];
const duration = (seconds) => (seconds < 120 ? plural(seconds, "second") : seconds < 7200 ? plural(Math.round(seconds / 60), "minute") : seconds < 172_800 ? plural(Math.round(seconds / 3600), "hour") : plural(Math.round(seconds / 86_400), "day"));

// ---------- state ----------

let vault;
let transfers = new Map();
let checkedTo = 0;
/** True once the whole week has been searched. */
let complete = false;
let updating = false;
let reading = new Set();
let trouble;
let session = 0;

const newest = () => [...transfers.values()].sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
const payments = () => newest().filter((item) => item.out);

/** Number the keys of each lane, by following them back from the one that is ready now. */
function keyNumbers() {
  const numbers = new Map();
  for (const lane of vault.lanes) {
    let next = lane.keyHash;
    let number = lane.step;
    const used = payments().filter((item) => item.proof?.lane === lane.id);
    for (const item of used) {
      if (item.proof.nextKeyHash !== next) break;
      numbers.set(item.id, number);
      next = item.proof.keyHash;
      number--;
    }
  }
  return numbers;
}

function save() {
  store.set(`kleidi-seen-${vault.address}`, { items: newest().slice(0, KEEP), to: complete ? checkedTo : 0 });
}

function add(items) {
  for (const item of items) transfers.set(item.id, { ...transfers.get(item.id), ...item });
}

/** Read which key signed each payment, for those not read yet. */
async function loadProofs(mine) {
  const missing = payments().filter((item) => !item.proof && !item.old && !reading.has(item.id)).slice(0, 60);
  for (const item of missing) reading.add(item.id);
  await inTurn(missing, async ({ id, hash }) => {
    if (mine !== session) return;
    try {
      add([{ id, proof: await loadProof(hash, vault.address) }]);
    } catch (err) {
      if (err.code === "TOO_OLD") add([{ id, old: true }]);
    }
    if (mine === session) reading.delete(id);
  }, 3);
  if (mine === session && missing.length) render();
}

/** Look at the vault again, and for payments since the last look. */
async function update(mine) {
  if (updating) return;
  updating = true;
  try {
    const [next, { oldest, latest }] = await Promise.all([loadVault(vault.address), range()]);
    if (mine !== session) return;
    vault = next;
    render();
    const fresh = !checkedTo;
    // Look again at the last few ledgers, in case the server was still adding them.
    const from = Math.max(oldest, (checkedTo || latest - 2000) - 5);
    for (const [start, end] of windows(from, latest)) {
      const items = await findTransfers(vault, start, end);
      if (mine !== session) return;
      add(items);
    }
    checkedTo = latest;
    trouble = undefined;
    render();
    if (fresh) lookBack(mine, oldest, from - 1);
    await loadProofs(mine);
    if (mine === session) save();
  } catch (err) {
    if (mine === session) trouble = err;
  } finally {
    if (mine === session) {
      updating = false;
      render();
    }
  }
}

/** Search the rest of the week once, in the background. Parts that fail are tried again. */
async function lookBack(mine, from, to) {
  let left = windows(from, to);
  for (let wait = 5000; left.length && mine === session; wait = Math.min(wait * 2, 60_000)) {
    const failed = [];
    await inTurn(left, async ([start, end]) => {
      if (mine !== session) return;
      try {
        const items = await findTransfers(vault, start, end);
        if (mine !== session || !items.length) return;
        add(items);
        render();
        loadProofs(mine);
      } catch {
        failed.push([start, end]);
      }
    }, 2);
    left = failed;
    if (left.length) await new Promise((again) => setTimeout(again, wait));
  }
  if (mine !== session) return;
  complete = true;
  await loadProofs(mine);
  if (mine !== session) return;
  save();
  render();
}

async function open(address) {
  const mine = ++session;
  const seen = store.get(`kleidi-seen-${address}`, {});
  vault = undefined;
  trouble = undefined;
  updating = false;
  reading = new Set();
  transfers = new Map((seen.items ?? []).map((item) => [item.id, item]));
  checkedTo = seen.to || 0;
  complete = checkedTo > 0;
  main.replaceChildren(h("p", { class: "loading" }, "Opening your vault…"));
  try {
    const loaded = await loadVault(address);
    if (mine !== session) return;
    vault = loaded;
    store.set("kleidi-vaults", [address, ...recent().filter((item) => item !== address)].slice(0, 5));
    store.set("kleidi-open", address);
    render();
    await update(mine);
  } catch (err) {
    if (mine !== session) return;
    session++;
    if (store.get("kleidi-open") === address) store.set("kleidi-open", null);
    showLogin(err, address);
  }
}

function logOut() {
  session++;
  store.set("kleidi-open", null);
  if (vault) localStorage.removeItem(`kleidi-seen-${vault.address}`);
  store.set("kleidi-vaults", recent().filter((item) => item !== vault?.address));
  vault = undefined;
  location.hash = "";
}

// ---------- log in ----------

function showLogin(err, typed = "") {
  document.title = "Log in, Kleidi";
  $("tabs").hidden = true;
  $("account").replaceChildren();
  $("notices").replaceChildren();
  const input = h("input", {
    id: "vault", class: "mono", placeholder: "C…", autocomplete: "off", autocapitalize: "characters", spellcheck: "false",
    "aria-describedby": "problem", "aria-invalid": err ? "true" : null,
  });
  input.value = typed;
  const problem = h("p", { id: "problem", class: "warn", role: "alert" }, err && (err.code === "NOT_FOUND"
    ? `${err.message} Check it for mistakes. Stellar also clears testnet a few times a year.`
    : err.code === "OFFLINE" ? `${err.message} Check your connection and try again.` : err.message));
  const complain = (text) => {
    problem.textContent = text;
    input.setAttribute("aria-invalid", "true");
    input.focus();
  };
  const form = h("form", {
    onsubmit: (event) => {
      event.preventDefault();
      const text = input.value.trim();
      if (/^S[A-Z2-7]{55}$/i.test(text) || /^[0-9a-f]{64}$/i.test(text)) {
        input.value = "";
        return complain("That looks like a secret key, so it was cleared. Never paste one into a website. Use the vault address, which starts with C.");
      }
      const value = text.toUpperCase();
      if (value.startsWith("G")) return complain("That is an ordinary Stellar account. Your vault address starts with C.");
      if (!contractBytes(value)) return complain("That is not a full vault address. It starts with C and has 56 letters and numbers.");
      if (location.hash === `#${value}/wallet`) open(value);
      else location.hash = `${value}/wallet`;
    },
  }, h("label", {}, "Vault address", input), problem, h("button", { class: "btn main" }, "Log in"));
  const known = recent();
  main.replaceChildren(h("section", { class: "band" }, h("div", { class: "wrap login" },
    h("div", {},
      h("h1", {}, "Log in to your wallet"),
      h("p", {}, "See your balance, payments, receipts, keys and limits from any browser."),
      form,
      h("p", { class: "safe" }, "No password needed. This app can look at a vault but can never spend from it, and it will never ask for a key. Anyone with a vault address can see the same details, because they are public on Stellar."),
      known.length > 0 && h("section", { class: "recent" }, h("h2", {}, "Opened before"), h("ul", {}, known.map((item) => h("li", {}, h("a", { href: `#${item}/wallet` }, short(item))))))),
    h("div", { class: "new" },
      h("h2", {}, "No wallet yet?"),
      h("ol", {},
        h("li", {}, h("div", {}, "Run this on your computer. You need Node.js 22 or newer.",
          h("div", { class: "code" }, ["mkdir my-agent && cd my-agent", "npx kleidi ui"].map((line) => h("div", {}, h("code", {}, line), copyButton("Copy", line, "Command")))))),
        h("li", {}, h("p", {}, "Your browser opens. Click “Create my wallet”. It’s free and uses test money.")),
        h("li", {}, h("p", {}, "Click “Copy address”, then paste it here."))),
      h("p", { class: "note" }, "The wallet is made on your computer so that its keys never reach a website.")))));
  if (!known.length || err) input.focus();
}

// ---------- pages ----------

const VIEWS = { wallet: ["Wallet", walletView], payments: ["Payments", paymentsView], keys: ["Keys", keysView], rules: ["Rules", rulesView] };
const link = (view) => `#${vault.address}/${view}`;

function row(item) {
  const what = item.out ? short(item.to) : "Money added";
  return h("li", {}, h("a", { class: "pay", href: link(`receipt/${item.hash}`) },
    miniKey(item.out ? item.proof?.keyHash : null),
    h("div", { class: "what" }, h("b", {}, item.out ? `To ${what}` : what), h("span", { class: "sub" }, item.out ? ago(item.at) : `${ago(item.at)}. From ${short(item.from)}`)),
    h("span", { class: "amt" }, `${item.out ? "" : "+"}${amount(item.amount)}`),
    h("span", { class: `state ${item.out ? "confirmed" : "in"}` }, item.out ? "Paid" : "Received")));
}

function list(items, none) {
  if (items.length) return h("ul", {}, items.map(row));
  return h("div", { class: "empty" }, h("p", {}, !complete ? "Looking through the last week of payments…" : none));
}

function walletView() {
  const lane = vault.lanes[0];
  const used = vault.dailyLimit ? Math.min(100, Number((vault.spent * 1000n) / vault.dailyLimit) / 10) : 0;
  const bar = h("i");
  bar.style.width = `${used}%`;
  const made = vault.lanes.reduce((sum, item) => sum + item.step, 0);
  return [
    h("section", { class: `hero${vault.frozen ? " frozen" : ""}` }, h("div", { class: "wrap" },
      h("div", {}, h("dl", {}, h("dt", {}, "Your agent’s wallet holds"),
        h("dd", { class: "balance" }, vault.symbol ? amount(vault.balance, false) : String(vault.balance), h("small", {}, vault.symbol ?? "units"))),
        h("div", { class: "meter", role: "img", "aria-label": `${used}% of the daily limit used` }, bar),
        h("p", {}, `${amount(vault.spent, false)} of ${amount(vault.dailyLimit)} spent in the last 24 hours. Up to ${amount(vault.maxPayment, false)} per payment.`),
        h("div", { class: "vault" }, h("span", { class: "mono" }, short(vault.address)), copyButton("Copy address", vault.address, "Vault address", "btn"))),
      h("div", { class: "keyart" }, keySvg(lane.keyHash, `The one-time key that is ready now, number ${lane.step + 1}`),
        h("p", {}, vault.frozen ? "The vault is frozen, so no key can sign." : `Key ${lane.step + 1} signs the next payment. After that it never works again, even if someone steals it.`)))),
    h("section", { class: "band" }, h("div", { class: "wrap split" },
      h("div", {}, h("div", { class: "head" }, h("h2", {}, "Latest activity"), h("a", { href: link("payments") }, "See all")), list(newest().slice(0, 6), "No payments in the last week.")),
      h("div", { class: "side" },
        h("section", {}, h("div", { class: "head" }, h("h2", {}, "Vault")), facts([
          ["State", vault.frozen ? "Frozen" : "Working"], ["Payments made", String(made)], ["Lanes", String(vault.lanes.length)], ["Can pay", plural(vault.recipients.length, "address").replace("addresss", "addresses")],
        ]))))),
  ];
}

function paymentsView() {
  const all = newest();
  const out = all.filter((item) => item.out);
  const sum = (items) => amount(items.reduce((total, item) => total + BigInt(item.amount), 0n));
  return page("Payments", "Open any payment to see its receipt.",
    h("dl", { class: "stats" }, [["Paid out", sum(out)], ["Payments", String(out.length)], ["Added", sum(all.filter((item) => !item.out))]].map(([name, value]) => h("div", {}, h("dt", {}, name), h("dd", {}, value)))),
    list(all, "No payments in the last week."),
    !complete && all.length > 0 && h("p", { class: "note" }, "Still looking for older payments…"),
    h("p", { class: "note" }, "Stellar’s public server keeps about a week of payments. This browser remembers the ones it has seen, until you log out. For older ones, ",
      h("a", { href: `https://stellar.expert/explorer/testnet/contract/${vault.address}`, rel: "noreferrer" }, "see the vault on stellar.expert"), "."));
}

function keysView() {
  const numbers = keyNumbers();
  const used = payments().filter((item) => item.proof?.keyHash);
  return page("Keys", "Each payment uses a new key that works once. These are fingerprints, which are safe to show. The keys themselves stay with your signer.",
    h("div", { class: "lanes" }, vault.lanes.map((lane) => h("article", { class: vault.frozen ? "frozen" : null },
      keySvg(lane.keyHash, `Key ${lane.step + 1} of lane ${lane.id}`),
      h("div", {}, h("h2", {}, `Lane ${lane.id}: key ${lane.step + 1} is ready`), facts([
        ["Fingerprint", h("span", { class: "mono" }, lane.keyHash)],
        ["Keys used", String(lane.step)],
        ["Lane budget today", `${amount(lane.spentToday, false)} of ${amount(lane.budget)} used`],
      ]))))),
    h("section", { class: "keys" }, h("div", { class: "head" }, h("h2", {}, "Used keys")),
      used.length ? h("ul", {}, used.map((item) => h("li", {}, h("a", { class: "pay", href: link(`receipt/${item.hash}`) },
        miniKey(item.proof.keyHash),
        h("div", { class: "what" }, h("b", {}, numbers.has(item.id) ? `Key ${numbers.get(item.id)}, lane ${item.proof.lane}` : `Lane ${item.proof.lane}`), h("span", { class: "sub mono" }, item.proof.keyHash)),
        h("span", { class: "amt" }, amount(item.amount)), h("span", { class: "state failed" }, "Retired")))))
        : h("div", { class: "empty" }, h("p", {}, !complete ? "Looking through the last week of payments…" : "No keys used in the last week."))));
}

function rulesView() {
  return page("Rules", "The contract enforces these. Your agent cannot change them.",
    facts([
      ["State", vault.frozen ? "Frozen. Nothing can be paid." : "Working"],
      ["Largest payment", amount(vault.maxPayment)],
      ["Daily limit", `${amount(vault.dailyLimit)}, ${amount(vault.spent, false)} used in the last 24 hours`],
      ["Token", vault.symbol ?? "Custom token", h("br"), ...address(vault.token)],
      ["Guardians", `${vault.guardians}. Two of them can replace every payment key.`],
      ["Recovery wait", duration(vault.recoveryDelay)],
    ]),
    h("section", { class: "keys" }, h("div", { class: "head" }, h("h2", {}, "Addresses it can pay")),
      h("ul", { class: "who" }, vault.recipients.map((item) => h("li", {}, h("span", { class: "mono addr-full" }, item, item === vault.pool && " (private pool)"), copyButton("Copy", item, "Address"))))),
    h("p", { class: "note" }, "Only the owner key can change these, and it stays on your computer. ", h("a", { href: "../docs/limits.html" }, "How to change your limits"), ". ", h("a", { href: "../docs/recovery.html" }, "How to freeze and recover"), "."));
}

function receiptView(hash) {
  const item = newest().find((one) => one.hash === hash);
  const back = h("a", { class: "btn", href: link("payments") }, "All payments");
  if (!item) {
    return page("Receipt", null, h("div", { class: "empty" }, h("p", {}, complete ? "This payment is not in the last week of this vault." : "Looking for this payment…"),
      h("a", { href: `https://stellar.expert/explorer/testnet/tx/${hash}`, rel: "noreferrer" }, "Look for it on stellar.expert"), back));
  }
  const { proof } = item;
  const number = keyNumbers().get(item.id);
  return [h("section", { class: "band" }, h("div", { class: "wrap" },
    h("div", { class: "actions" }, back, copyButton("Copy link", location.href, "Link", "btn"), h("button", { type: "button", class: "btn", onclick: () => print() }, "Print or save as PDF")),
    h("article", { class: "receipt" },
      h("div", { class: "sum" }, h("div", {}, h("h1", {}, item.out ? "Paid" : "Received"), h("p", {}, amount(item.amount))), proof?.keyHash && keySvg(proof.keyHash, "The one-time key that signed this payment")),
      facts([
        ["Date", new Date(item.at).toLocaleString(undefined, { dateStyle: "long", timeStyle: "medium" })],
        ["To", ...address(item.to)],
        ["From", ...address(item.from)],
        proof?.keyHash && ["Signed with", `${number ? `Key ${number}, lane` : "Lane"} ${proof.lane}. Now retired.`, h("br"), h("span", { class: "mono" }, proof.keyHash)],
        proof?.keyHash && ["Next key", h("span", { class: "mono" }, proof.nextKeyHash)],
        proof && ["Network fee", `${(Number(proof.fee) / 1e7).toFixed(7).replace(/0+$/, "").replace(/\.$/, "")} XLM, paid by `, ...address(proof.payer)],
        ["Transaction", h("span", { class: "mono" }, item.hash), copyButton("Copy", item.hash, "Transaction")],
        ["Ledger", item.ledger.toLocaleString()],
        ["Network", "Stellar testnet. Test money only."],
        ["Proof", h("a", { href: `https://stellar.expert/explorer/testnet/tx/${item.hash}`, rel: "noreferrer" }, "See this payment on stellar.expert")],
      ])),
    item.out && h("p", { class: "note" }, "Your own name for the payment, the request ID, is not on Stellar. You can find it in the dashboard on your computer.")))];
}

function page(title, intro, ...children) {
  return [h("section", { class: "band" }, h("div", { class: "wrap" }, h("div", { class: "intro" }, h("h1", {}, title), intro && h("p", { class: "soft" }, intro)), children))];
}

// ---------- drawing ----------

let shown = "";
function render() {
  if (!vault) return;
  const [, view = "wallet", detail] = location.hash.slice(1).split("/");
  const known = Object.hasOwn(VIEWS, view) ? view : "wallet";
  const receipt = view === "receipt" && /^[0-9a-f]{64}$/.test(detail ?? "");
  const current = receipt ? "payments" : known;
  // Draw only when something changed, so a selection or a focused button is not lost.
  const next = JSON.stringify([location.hash, vault, newest(), complete, trouble?.message, Math.floor(Date.now() / 60_000)], (key, value) => (typeof value === "bigint" ? String(value) : value));
  if (next === shown && main.dataset.vault === vault.address) return;
  const moved = main.dataset.at !== location.hash;
  shown = next;
  main.dataset.vault = vault.address;
  main.dataset.at = location.hash;
  document.title = `${receipt ? "Receipt" : VIEWS[current][0]}, Kleidi`;
  $("tabs").hidden = false;
  $("tabs").replaceChildren(...Object.entries(VIEWS).map(([name, [label]]) => h("a", { href: link(name), "aria-current": name === current && "page" }, label)));
  $("account").replaceChildren(h("span", {}, short(vault.address)), h("button", { type: "button", class: "quiet", onclick: logOut }, "Log out"));
  $("notices").replaceChildren(...[
    trouble && h("div", { class: "notice" }, h("p", {}, `${trouble.message} This may be out of date. Trying again soon.`)),
    vault.recoveryReady && h("div", { class: "notice bad" }, h("p", {}, "Someone started a recovery that replaces every payment key. If it wasn’t you, cancel it from your terminal.")),
    vault.frozen && h("div", { class: "notice bad" }, h("p", {}, "The vault is frozen. Nothing can be paid until the owner unfreezes it.")),
  ].filter(Boolean));
  main.replaceChildren(...(receipt ? receiptView(detail) : VIEWS[known][1]()));
  if (moved) scrollTo(0, 0);
}

function go() {
  const [address] = location.hash.slice(1).split("/");
  if (!address) {
    const last = store.get("kleidi-open");
    if (last && contractBytes(last)) return location.replace(`#${last}/wallet`);
    session++;
    vault = undefined;
    main.dataset.vault = "";
    return showLogin();
  }
  if (!contractBytes(address)) {
    session++;
    vault = undefined;
    main.dataset.vault = "";
    return showLogin({ message: "That link does not hold a full vault address." });
  }
  if (vault?.address === address) return render();
  open(address);
}

addEventListener("hashchange", go);
go();
setInterval(() => document.hidden || !vault || update(session), 15_000);
document.addEventListener("visibilitychange", () => document.hidden || !vault || update(session));
