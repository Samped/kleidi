// The Kleidi web app. People log in with their email and link their vaults. The page reads vaults
// from Stellar. To change something, it uses the online wallet in the account (online.js), or asks
// the Kleidi program on the owner's computer (device.js).
// Text from the network only ever goes in as text, never as HTML.

import { controlsView } from "../controls.js";
import { keySvg, miniKey } from "../key.js";
import { ago, busy, codeBox, copy, field, formatAmount, h, newId, parseAmount, reveal, short, toast } from "../shared.js";
import * as account from "./account.js";
import { contractBytes, findTransfers, inTurn, loadProof, loadVault, range, windows } from "./chain.js";
import * as device from "./device.js";
import { INSTALL, guides, payCode, tabs } from "./integrate.js";
import * as online from "./online.js";

const $ = (id) => document.getElementById(id);
const main = $("main");
const KEEP = 500;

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
// ---------- small helpers ----------

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

const amount = (raw, withSymbol = true) => `${formatAmount(raw, vault.symbol)}${withSymbol ? ` ${vault.symbol ?? "units"}` : ""}`;

const copyButton = (label, text, name, cls = "quiet") =>
  h("button", { type: "button", class: cls, "aria-label": `${label} ${name.toLowerCase()}`, onclick: () => copy(text, name) }, label);

const facts = (rows) => h("dl", { class: "facts" }, rows.filter(Boolean).map(([name, ...value]) => h("div", {}, h("dt", {}, name), h("dd", {}, value))));
const address = (text) => [h("span", { class: "mono" }, text), copyButton("Copy", text, "Address")];
const duration = (seconds) => (seconds < 120 ? plural(seconds, "second") : seconds < 7200 ? plural(Math.round(seconds / 60), "minute") : seconds < 172_800 ? plural(Math.round(seconds / 3600), "hour") : plural(Math.round(seconds / 86_400), "day"));

// ---------- state ----------

/** The vaults linked to this account: [{ address, name }]. */
let linked = [];
/** What signs for this vault, the open online wallet or the program on this computer: { online, wallet, error } */
let computer = {};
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
  computer = {};
  forms = {};
  reading = new Set();
  transfers = new Map((seen.items ?? []).map((item) => [item.id, item]));
  checkedTo = seen.to || 0;
  complete = checkedTo > 0;
  main.replaceChildren(h("p", { class: "loading" }, "Opening your vault…"));
  try {
    const loaded = await loadVault(address);
    if (mine !== session) return;
    vault = loaded;
    if (account.user()) store.set("kleidi-open", address);
    render();
    checkComputer();
    await update(mine);
  } catch (err) {
    if (mine !== session) return;
    session++;
    header();
    const text = err.code === "NOT_FOUND" ? `${err.message} Stellar clears testnet a few times a year, and old vaults go with it.` : err.message;
    message("This vault could not be opened", text,
      h("button", { type: "button", class: "btn main", onclick: () => open(address) }, "Try again"),
      account.user() && h("a", { class: "btn", href: "#account" }, "Your account"));
  }
}

function clearBrowser() {
  online.lock();
  device.forgetAll();
  for (const key of Object.keys(localStorage)) if (key.startsWith("kleidi-")) localStorage.removeItem(key);
}

async function logOut() {
  session++;
  vault = undefined;
  linked = [];
  loadedFor = undefined;
  const left = account.logOut();
  clearBrowser();
  await left;
  location.hash = "";
  go();
}

/** Ask the program on this computer how it is, if this browser is connected to it. */
async function checkComputer() {
  if (vault && account.user() && online.has(vault.address)) {
    const { address } = vault;
    const wallet = online.isOpen(address) && await online.look(address).catch(() => null);
    // If the account could not be reached, what was read before still holds.
    if (vault?.address === address && (wallet || !online.isOpen(address))) computer = wallet ? { online: true, wallet } : {};
    return render();
  }
  if (!vault || !account.user() || !device.known(vault.address)) {
    computer = {};
    return render();
  }
  const { address } = vault;
  try {
    const wallet = await device.call(address, "wallet");
    if (vault?.address === address) computer = { online: wallet.vault === address, wallet, error: wallet.vault === address ? undefined : { message: "Kleidi is running with another wallet." } };
  } catch (error) {
    if (vault?.address === address) computer = { online: false, error };
  }
  render();
}

/** Do something with the keys, wherever they are. */
const send = (address, name, body) => (online.has(address) ? online.call(address, name, body) : device.call(address, name, body));
function ask(address, action, body, say) {
  if (!online.has(address)) return device.ask(address, action, body, say);
  if (action === "fetch") return online.call(address, "fetch", body);
  say("Working", "This usually takes a few seconds.");
  const now = { ...vault, maxPayment: String(vault.maxPayment), dailyLimit: String(vault.dailyLimit), lanes: vault.lanes.map((lane) => lane.id) };
  return online.call(address, "change", { action, ...body }, now);
}

// ---------- log in ----------

const box = (...children) => h("section", { class: "band" }, h("div", { class: "wrap card" }, children));

/** The way in: a form on one side, and a key that stays on screen from the email to the wallet. */
let gateKey;
function gate(name, ...children) {
  const pane = h("div", { class: "pane" }, children);
  const open = main.querySelector(".gate");
  main.dataset.vault = "";
  if (open) {
    open.dataset.step = name;
    return open.querySelector(".pane").replaceWith(pane);
  }
  const print = h("p", { class: "print" });
  const art = keySvg(randomHash());
  gateKey = { cut(hash) { art.cut(hash); print.textContent = hash; } };
  const mine = h("section", { class: "gate", "data-step": name }, h("div", { class: "side-form" }, pane),
    h("div", { class: "show", "aria-hidden": "true" }, h("p", {}, "Every payment gets a new key."), art, print));
  main.replaceChildren(mine);
  gateKey.cut(randomHash());
  // A new key every few seconds, except while a code is cutting it.
  const turn = setInterval(() => {
    if (!mine.isConnected) return clearInterval(turn);
    if (!document.hidden && !mine.querySelector(".slots.has")) gateKey.cut(randomHash());
  }, 3200);
}
const randomHash = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** One real input under a row of boxes, so typing, pasting and filling in from a message all work. */
/** How many digits the login service puts in a code. Supabase: Email OTP length. */
const CODE_LENGTH = 8;

function codeBoxes(onChange) {
  const input = h("input", { id: "code", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "24", "aria-label": "Code from the email", spellcheck: "false" });
  const row = h("div", { class: "slots" }, input);
  const base = randomHash();
  const draw = () => {
    const value = input.value;
    row.classList.toggle("has", value.length > 0);
    row.replaceChildren(input, ...Array.from({ length: CODE_LENGTH }, (_, i) =>
      h("span", { class: `${value[i] ? "full" : ""}${i === Math.min(value.length, CODE_LENGTH - 1) ? " next" : ""}`, "aria-hidden": "true" }, value[i] ?? "")));
  };
  input.addEventListener("input", () => {
    input.value = input.value.replace(/\D/g, "").slice(0, CODE_LENGTH);
    row.classList.remove("wrong");
    draw();
    input.focus();
    if (input.value) {
      // Each digit cuts a few more teeth.
      let seed = 7;
      gateKey?.cut([...base].map((char, i) => {
        seed = (seed * 31 + Number(input.value[i % input.value.length]) * 17 + i) % 251;
        return i / 4 < input.value.length ? (seed % 16).toString(16) : char;
      }).join(""));
    }
    onChange();
    // The last digit logs in by itself.
    if (input.value.length === CODE_LENGTH) input.form.requestSubmit();
  });
  // Typing always adds at the end, where the marked box is.
  for (const name of ["focus", "click"]) input.addEventListener(name, () => input.setSelectionRange(input.value.length, input.value.length));
  draw();
  return { input, el: row, clear() { input.value = ""; draw(); row.classList.add("wrong"); input.focus(); } };
}

function message(title, text, ...actions) {
  main.dataset.vault = "";
  main.replaceChildren(box(h("h1", {}, title), h("p", { class: "soft" }, text), h("div", { class: "row" }, actions)));
}

function showLogin() {
  main.dataset.vault = "";
  document.title = "Log in, Kleidi";
  header();
  if (!account.ready) return message("Login is not open yet", "Accounts are being set up. Until then, run npx kleidi ui on your computer to use your dashboard.", h("a", { class: "btn", href: "../docs/quickstart.html" }, "Read the quickstart"));
  const email = field("Email", null, { id: "email", type: "email", autocomplete: "email", inputmode: "email", placeholder: "you@example.com", required: true });
  const problem = h("p", { class: "warn", role: "alert" });
  const next = h("button", { class: "btn main" }, "Send me a code");
  gate("email",
    h("h1", {}, "Log in to Kleidi"),
    h("p", { class: "soft" }, "We’ll email you a code. New here? This makes your account too."),
    h("form", { novalidate: true, onsubmit: (event) => {
      event.preventDefault();
      const address = email.input.value.trim();
      problem.textContent = "";
      if (!/^\S+@\S+\.\S+$/.test(address)) {
        problem.textContent = "Enter your full email address.";
        return email.input.focus();
      }
      busy(next, "Sending", async () => showCode(address, await account.sendCode(address)), (err) => { problem.textContent = err.message; });
    } }, email.el, problem, next));
  email.input.focus();
}

function showCode(address, sent) {
  const problem = h("p", { class: "warn", role: "alert" });
  const code = codeBoxes(() => { problem.textContent = ""; });
  const enter = h("button", { class: "btn main" }, "Log in");
  const test = h("p", { class: "test" });
  const showTest = (data) => { test.textContent = account.testing ? `Test login, no email is sent. Your code is ${data.test_code}` : ""; };
  showTest(sent);
  const again = h("button", { type: "button", class: "quiet", disabled: true, onclick: () => busy(again, "Sending", async () => {
    showTest(await account.sendCode(address));
    toast("New code sent");
  }, (err) => { problem.textContent = err.message; }).then(wait) }, "Send a new code");
  // The login service sends one code a minute.
  function wait() {
    let left = account.testing ? 3 : 60;
    again.disabled = true;
    const tick = () => {
      again.disabled = left > 0;
      again.textContent = left > 0 ? `Send a new code in ${left}s` : "Send a new code";
      if (left-- > 0 && again.isConnected) setTimeout(tick, 1000);
    };
    tick();
  }
  gate("code",
    h("h1", {}, "Enter your code"),
    h("p", { class: "soft" }, "We sent it to ", h("b", {}, address), ". Not there? Look in your spam folder."),
    test,
    h("form", { novalidate: true, onsubmit: (event) => {
      event.preventDefault();
      if (enter.disabled) return;
      const { value } = code.input;
      problem.textContent = "";
      if (value.length !== CODE_LENGTH) {
        problem.textContent = `Enter all ${CODE_LENGTH} digits from the email.`;
        return code.input.focus();
      }
      busy(enter, "Checking", async () => {
        await account.logIn(address, value);
        await go();
      }, (err) => {
        problem.textContent = err.message;
        if (err.code === "BAD_CODE") code.clear();
      });
    } }, code.el, problem, enter, h("div", { class: "under" }, again, h("button", { type: "button", class: "quiet", onclick: showLogin }, "Use another email"))));
  wait();
  code.input.focus();
}

// ---------- account and vaults ----------

const nameOf = (address) => linked.find((item) => item.address === address)?.name || short(address);

/** The two password boxes, and what is wrong with them. The email helps password managers. */
function newPassword(label) {
  const props = { type: "password", autocomplete: "new-password" };
  const first = field(label, `At least ${online.MIN_PASSWORD} characters. We never see it and cannot reset it.`, { ...props, id: "password" });
  const again = field("Type it again", null, { ...props, id: "password-again" });
  return {
    parts: [h("input", { type: "text", autocomplete: "username", value: account.user().email, hidden: true, readonly: true }), first.el, again.el],
    input: first.input,
    value: () => first.input.value,
    problem: () => online.passwordProblem(first.input.value, again.input.value, account.user().email),
  };
}

function showCreate(why = "") {
  vault = undefined;
  main.dataset.vault = "";
  const waiting = online.unfinished();
  document.title = "Create your wallet, Kleidi";
  header();
  const password = waiting ? field("Wallet password", null, { id: "password", type: "password", autocomplete: "current-password" }) : newPassword("Choose a wallet password");
  const problem = h("p", { class: "warn", role: "alert" }, why);
  const progress = h("p", { class: "soft", role: "status" });
  const make = h("button", { class: "btn main" }, waiting ? "Finish my wallet" : "Create my wallet");
  gate("create",
    h("h1", {}, waiting ? "Finish your wallet" : "Create your wallet"),
    h("p", { class: "soft" }, waiting
      ? "Your wallet was only half made. Enter its password to carry on."
      : "You get your own vault on Stellar with 10,000 test XLM. Choose a password for this wallet. It is not for logging in: you need it only to pay or change something."),
    h("form", { novalidate: true, onsubmit: (event) => {
      event.preventDefault();
      const typed = waiting ? password.input.value : password.value();
      problem.textContent = waiting ? (typed ? "" : "Enter your wallet password.") : password.problem();
      if (problem.textContent) return password.input.focus();
      busy(make, "Creating", async () => {
        progress.textContent = "Locking your keys. This takes about a minute, so keep this page open.";
        const address = await online.create(typed, (step) => { progress.textContent = `${step}…`; });
        await account.linkVault(address, "").catch(() => undefined);
        await loadLinked();
        await showRecovery(address);
      }, (err) => {
        progress.textContent = "";
        problem.textContent = err.message;
        // The next try carries on from here, and needs the same password.
        if (online.unfinished() && !waiting) showCreate(`${err.message} Your progress is saved, so you can carry on.`);
      });
    } }, waiting ? password.el : password.parts, problem, make, progress),
    linked.length > 0 && h("p", { class: "note" }, "You also have: ", linked.map((item, i) => [i > 0 && ", ", h("a", { href: `#${item.address}/wallet` }, item.name || short(item.address))]).flat()),
    !waiting && !linked.length && h("p", { class: "note" }, "Already have a wallet on your computer? ", h("a", { href: "#link" }, "Link it instead")));
  password.input.focus();
}

async function saveRecovery(address) {
  download(`kleidi-recovery-${address.slice(0, 5)}-${address.slice(-5)}.json`, await online.recoveryFile(address));
}

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  h("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** The last step of making a wallet. */
async function showRecovery(address) {
  main.dataset.vault = "";
  header();
  const next = h("button", { type: "button", class: "btn", disabled: true, onclick: () => busy(next, "Opening", async () => {
    await online.recoverySaved(address);
    location.hash = `${address}/wallet`;
  }) }, "I saved it. Open my wallet");
  const get = h("button", { type: "button", class: "btn main", onclick: () => busy(get, "Preparing", async () => {
    await saveRecovery(address);
    next.disabled = false;
  }) }, "Download my recovery file");
  gate("ready",
    h("h1", {}, "Your wallet is ready"),
    h("p", { class: "soft" }, "Save your recovery file now. It opens the wallet if you forget the password. If you lose both, nobody can get the wallet back, not even us."),
    h("p", { class: "soft" }, "Keep it private, and somewhere other than your email."),
    h("div", { class: "stack" }, get, next));
}

/** Shown where something needs the keys and the online wallet is locked. */
function unlockBox(what) {
  const { address } = vault;
  const problem = h("p", { class: "warn", role: "alert" });
  const fail = (err) => { problem.textContent = err.message; };
  const el = h("div", { class: "new help" });
  const opened = async () => {
    // What was typed before the wallet asked for its password is still there.
    forms = { pay: forms.pay, integrate: forms.integrate };
    await checkComputer();
    toast("Wallet unlocked");
  };
  const byPassword = () => {
    const password = field("Wallet password", null, { id: "unlock", type: "password", autocomplete: "current-password" });
    const go = h("button", { class: "btn main" }, "Unlock");
    problem.textContent = "";
    el.replaceChildren(h("h2", {}, "Unlock your wallet"), h("p", { class: "note" }, `Enter your wallet password to ${what}. It stays unlocked until you close this page, or for 30 minutes without use.`),
      h("form", { novalidate: true, onsubmit: (event) => {
        event.preventDefault();
        problem.textContent = "";
        busy(go, "Unlocking", async () => {
          await online.unlock(address, password.input.value);
          await opened();
        }, (err) => { fail(err); password.input.select(); });
      } }, h("input", { type: "text", autocomplete: "username", value: account.user().email, hidden: true, readonly: true }), password.el, problem,
        h("div", { class: "row" }, go, h("button", { type: "button", class: "quiet", onclick: byFile }, "Forgot the password?"))));
  };
  const byFile = () => {
    const file = field("Recovery file", "The kleidi-recovery file you downloaded when you made the wallet.", { id: "file", type: "file", accept: ".json,application/json" });
    const password = newPassword("New wallet password");
    const go = h("button", { class: "btn main" }, "Set the new password");
    problem.textContent = "";
    el.replaceChildren(h("h2", {}, "Use your recovery file"),
      h("form", { novalidate: true, onsubmit: (event) => {
        event.preventDefault();
        const [picked] = file.input.files;
        problem.textContent = picked ? password.problem() : "Choose your recovery file.";
        if (problem.textContent) return;
        busy(go, "Working", async () => {
          await online.recover(address, await picked.text(), password.value());
          await opened();
        }, fail);
      } }, file.el, password.parts, problem, h("div", { class: "row" }, go, h("button", { type: "button", class: "quiet", onclick: byPassword }, "Use the password"))));
  };
  byPassword();
  return el;
}

function showLink(typed = "") {
  main.dataset.vault = "";
  document.title = "Link a vault, Kleidi";
  header();
  const input = field("Vault address", null, { id: "vault", class: "mono", placeholder: "C…", autocapitalize: "characters", value: typed });
  const name = field("Name", "Only you see this.", { id: "name", placeholder: "My agent", maxlength: "40" });
  const problem = h("p", { class: "warn", role: "alert" });
  const add = h("button", { class: "btn main" }, "Link this vault");
  const complain = (text) => {
    problem.textContent = text;
    input.input.setAttribute("aria-invalid", "true");
    input.input.focus();
  };
  main.replaceChildren(h("section", { class: "band" }, h("div", { class: "wrap" },
    h("div", { class: "intro" }, h("h1", {}, linked.length ? "Link another vault" : "Link your vault"), h("p", { class: "soft" }, "This is for a wallet you already have. ", h("a", { href: "#create" }, "Create a new one here"), " if you don’t.")),
    h("div", { class: "login" },
      h("div", { class: "new" },
        h("h2", {}, "From your computer"),
        h("p", { class: "note" }, "This links a wallet that you made with the Kleidi command, and turns on the controls."),
        h("ol", {},
          h("li", {}, h("div", {}, "Run this in your wallet’s folder.",
            h("div", { class: "code" }, h("div", {}, h("code", {}, "npx kleidi ui"), copyButton("Copy", "npx kleidi ui", "Command"))))),
          h("li", {}, h("p", {}, "Your dashboard opens. Click “Link to my online account”. You come back here with the vault linked.")))),
      h("div", {},
        h("h2", {}, "With its address"),
        h("p", { class: "note" }, "You can watch the vault from any device, but not change it."),
        h("form", { novalidate: true, onsubmit: (event) => {
          event.preventDefault();
          const text = input.input.value.trim();
          if (/^S[A-Z2-7]{55}$/i.test(text) || /^[0-9a-f]{64}$/i.test(text)) {
            input.input.value = "";
            return complain("That looks like a secret key, so it was cleared. Never paste one into a website. A vault address starts with C.");
          }
          const value = text.toUpperCase();
          if (value.startsWith("G")) return complain("That is an ordinary Stellar account. A vault address starts with C.");
          if (!contractBytes(value)) return complain("That is not a full vault address. It starts with C and has 56 letters and numbers.");
          busy(add, "Linking", async () => {
            await loadVault(value);
            await account.linkVault(value, name.input.value.trim());
            await loadLinked();
            location.hash = `${value}/wallet`;
          }, (err) => (err.code === "LOGGED_OUT" ? showLogin() : complain(err.message)));
        } }, input.el, name.el, problem, add))))));
}

/** Asks for a typed word, because this can never be undone. */
function deleteWallet(address, change) {
  const button = h("button", { type: "button", class: "btn", onclick: () => {
    const word = field("Type DELETE to delete this wallet and its keys. Any money in it is lost for good.", null, { id: `delete-${address}` });
    const yes = h("button", { type: "button", class: "btn", onclick: () => {
      if (word.input.value.trim() !== "DELETE") return word.input.focus();
      change(yes, "Deleting", async () => {
        await online.remove(address);
        await account.unlinkVault(address);
        localStorage.removeItem(`kleidi-seen-${address}`);
        if (vault?.address === address) vault = undefined;
        if (store.get("kleidi-open") === address) store.set("kleidi-open", null);
      });
    } }, "Delete wallet");
    button.replaceWith(h("div", { class: "sure" }, word.el, h("div", { class: "row" }, yes, h("button", { type: "button", class: "btn", onclick: showAccount }, "Cancel"))));
    word.input.focus();
  } }, "Delete");
  return button;
}

function showAccount() {
  main.dataset.vault = "";
  document.title = "Your account, Kleidi";
  header();
  const user = account.user();
  const problem = h("p", { class: "warn", role: "alert" });
  const fail = (err) => { problem.textContent = err.message; };
  const change = (button, label, task) => busy(button, label, async () => {
    await task();
    await loadLinked();
    showAccount();
  }, fail);
  const rows = linked.map((item) => {
    const mine = online.has(item.address);
    const input = h("input", { "aria-label": `Name for ${short(item.address)}`, value: item.name, placeholder: "No name", maxlength: "40" });
    const save = h("button", { type: "button", class: "btn", onclick: () => change(save, "Saving", () => account.renameVault(item.address, input.value.trim())) }, "Save name");
    const remove = mine ? deleteWallet(item.address, change) : h("button", { type: "button", class: "btn", onclick: () => change(remove, "Unlinking", async () => {
      await account.unlinkVault(item.address);
      device.forget(item.address);
      localStorage.removeItem(`kleidi-seen-${item.address}`);
      if (vault?.address === item.address) vault = undefined;
      if (store.get("kleidi-open") === item.address) store.set("kleidi-open", null);
    }) }, "Unlink");
    return h("li", {}, h("div", {}, h("a", { class: "mono", href: `#${item.address}/wallet` }, short(item.address)), h("p", { class: "soft" }, mine ? "Online wallet" : device.known(item.address) ? "Connected to this computer" : "View only in this browser")),
      h("div", { class: "row" }, input, save, remove));
  });
  const remove = h("button", { type: "button", class: "btn", onclick: () => {
    if (!remove.dataset.sure) {
      remove.dataset.sure = "yes";
      remove.textContent = "Yes, delete my account";
      return;
    }
    busy(remove, "Deleting", async () => {
      await account.deleteAccount();
      await logOut();
      toast("Your account is deleted");
    }, fail);
  } }, "Delete my account");
  main.replaceChildren(h("section", { class: "band" }, h("div", { class: "wrap narrow" },
    h("div", { class: "intro" }, h("h1", {}, "Your account"), h("p", { class: "soft" }, `Logged in as ${user.email}`)),
    h("div", { class: "head" }, h("h2", {}, "Your wallets"), h("div", { class: "row" }, h("a", { class: "btn", href: "#create" }, online.unfinished() ? "Finish your new wallet" : "Create a wallet"), h("a", { class: "btn", href: "#link" }, "Link one you have"))),
    rows.length ? h("ul", { class: "mine" }, rows) : h("p", { class: "soft" }, "None yet."),
    problem,
    h("section", { class: "keys" }, h("h2", {}, "Delete your account"), h("p", { class: "note" }, online.addresses().length ? "This deletes your online wallets and their keys. The money in them can never be moved again, so move it first. Wallets on your computer are not touched." : "This removes your email and linked vaults from Kleidi. Your vaults stay on Stellar, and the keys on your computer are not touched."), h("p", { class: "note" }, remove)))));
}

// ---------- pages ----------

const VIEWS = { wallet: ["Wallet", walletView], payments: ["Payments", paymentsView], pay: ["Pay", payView], keys: ["Keys", keysView], integrate: ["Integrate", integrateView], controls: ["Controls", rulesView] };
/** Shown in the menu at the bottom of a phone screen. */
const ICONS = {
  wallet: "M3 8h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZL15 4v4M16 14h1.5",
  payments: "M6 3h12v18l-3-2-3 2-3-2-3 2ZM9.5 8h5M9.5 12h5",
  pay: "M5 19 19 5M9 5h10v10",
  keys: "M11 12a4 4 0 1 0-8 0 4 4 0 1 0 8 0H21v4M17 12v3",
  integrate: "m8 7-5 5 5 5M16 7l5 5-5 5",
  controls: "M4 7h8M18 7h2M4 17h2M12 17h8M17 7a2 2 0 1 0-4 0 2 2 0 1 0 4 0M11 17a2 2 0 1 0-4 0 2 2 0 1 0 4 0",
};
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}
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
          ["State", vault.frozen ? "Frozen" : "Working"], online.has(vault.address) ? ["Keys", computer.online ? "Unlocked" : "Locked with your password"] : ["Your computer", computer.online ? "Connected" : "Not connected"], ["Payments made", String(made)], ["Lanes", String(vault.lanes.length)], ["Can pay", vault.recipients.length === 1 ? "1 address" : `${vault.recipients.length} addresses`],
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

function payView() {
  // Someone who only has a link to the vault cannot pay from it.
  if (!account.user()) return page("Pay", null, h("p", {}, h("a", { href: "#" }, "Log in"), " to pay from your own wallet."));
  forms.pay ??= payForm();
  forms.pay.update();
  return [forms.pay.el];
}

function keysView() {
  const numbers = keyNumbers();
  const used = payments().filter((item) => item.proof?.keyHash);
  return page("Keys", "Each payment uses a new key that works once. These are fingerprints, which are safe to show. The keys themselves are never shown.",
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

/** What is needed before this page can change anything. */
function connectHelp(what) {
  if (online.has(vault.address)) return unlockBox(what);
  const known = device.known(vault.address);
  const retry = h("button", { type: "button", class: "btn", onclick: () => busy(retry, "Checking", checkComputer) }, "Check again");
  return h("div", { class: "new help" },
    h("h2", {}, known ? "Kleidi is not answering" : "Connect your computer"),
    h("p", { class: "note" }, known
      ? `${computer.error?.message ?? ""} Start it in your wallet’s folder to ${what}, and keep that terminal open. If your browser asks to reach devices or apps on this computer, allow it.`
      : `Your keys stay on your computer, so it has to be connected to ${what}. Run this in your wallet’s folder, then click “Link to my online account”.`),
    h("div", { class: "code" }, h("div", {}, h("code", {}, "npx kleidi ui"), copyButton("Copy", "npx kleidi ui", "Command"))),
    !known && h("p", { class: "note" }, "Don’t want to use a terminal? ", h("a", { href: "#create" }, "Create a wallet that works right here"), "."),
    known && h("p", { class: "note" }, "Still not working? Click “Link to my online account” in your dashboard again. Safari does not allow this connection, so use Chrome, Edge or Firefox."),
    known && h("div", { class: "row note" }, retry));
}

function signerNotice() {
  if (online.has(vault.address)) return null;
  if (!computer.online || computer.wallet.signerOnline) return null;
  const start = h("button", { type: "button", class: "btn", onclick: () => busy(start, "Starting", async () => {
    await device.call(vault.address, "signer", {});
    await checkComputer();
  }) }, "Start the signer");
  return h("div", { class: "notice" }, h("p", {}, "The signer on your computer is off, so nothing can be paid."), start);
}

/** Forms are kept between refreshes, so nothing that was typed is lost. */
let forms = {};

function rulesView() {
  if (!computer.online) {
    // Kept as it is while someone types a password, unless a rule changes.
    const rules = [vault.frozen, vault.maxPayment, vault.dailyLimit, vault.recipients].join();
    if (forms.lockedRules?.rules === rules && online.has(vault.address)) return forms.lockedRules.parts;
    const parts = page("Controls", "The contract enforces these rules. Your agent cannot change them.",
      h("div", { class: "work" },
        h("div", {}, facts([
          ["State", vault.frozen ? "Frozen. Nothing can be paid." : "Working"],
          ["Largest payment", amount(vault.maxPayment)],
          ["Daily limit", `${amount(vault.dailyLimit)}, ${amount(vault.spent, false)} used in the last 24 hours`],
          ["Token", vault.symbol ?? "Custom token"],
          ["Guardians", `${vault.guardians}. Two of them can replace every payment key.`],
          ["Recovery wait", duration(vault.recoveryDelay)],
        ]), h("section", { class: "keys" }, h("div", { class: "head" }, h("h2", {}, "Addresses it can pay")),
          h("ul", { class: "who" }, vault.recipients.map((item) => h("li", {}, h("span", { class: "mono addr-full" }, item, item === vault.pool && " (private pool)"), copyButton("Copy", item, "Address")))))),
        connectHelp("change your limits, freeze the wallet, or add a lane")));
    forms.lockedRules = { rules, parts };
    return parts;
  }
  forms.controls ??= controlsView({
    state: () => vault && { ...vault, recovering: !!vault.recoveryReady },
    can: () => computer.wallet?.can ?? { owner: false, guardians: false },
    change: async (action, body, say) => {
      const { address } = vault;
      const done = await ask(address, action, body, say);
      const next = await loadVault(address);
      if (vault?.address === address) vault = next;
      checkComputer();
      return done?.readyAt ? `Started. Press “Replace the keys” again after ${new Date(done.readyAt).toLocaleString()} to finish.` : "Done. The vault now follows this.";
    },
    note: h("p", { class: "soft" }, online.has(vault.address) ? "You are the owner. Changes reach the vault a few seconds after you save them." : "When you save, Kleidi asks you to approve it on your computer. Freezing works straight away."),
  });
  forms.signer ??= online.has(vault.address) ? passwordSection() : signerSwitch();
  forms.controls.update();
  forms.signer.update();
  return [forms.controls.el, forms.signer.el];
}

/** Password, recovery file and lock, for a wallet in the account. */
function passwordSection() {
  const { address } = vault;
  const password = newPassword("New wallet password");
  const problem = h("p", { class: "warn", role: "alert" });
  const save = h("button", { class: "btn" }, "Change the password");
  const form = h("form", { novalidate: true, onsubmit: (event) => {
    event.preventDefault();
    problem.textContent = password.problem();
    if (problem.textContent) return password.input.focus();
    busy(save, "Changing", async () => {
      await online.changePassword(address, password.value());
      form.reset();
      toast("Password changed");
    }, (err) => { problem.textContent = err.message; });
  } }, h("h2", {}, "Wallet password"), password.parts, problem, h("div", { class: "row" }, save));
  const get = h("button", { type: "button", class: "btn", onclick: () => busy(get, "Preparing", async () => {
    await saveRecovery(address);
    await online.recoverySaved(address);
    await checkComputer();
  }) }, "Download my recovery file");
  const settle = h("button", { type: "button", class: "btn", onclick: () => busy(settle, "Checking", async () => {
    const done = await online.call(address, "settle");
    toast(done.recovered === false ? "Nothing is waiting" : "Payments updated");
  }) }, "Settle waiting payments");
  const item = (title, text, button) => h("li", {}, h("h3", {}, title), h("p", { class: "soft" }, text), h("div", {}, button));
  return {
    el: h("section", { class: "band flush" }, h("div", { class: "wrap work" }, form, h("ul", { class: "acts" },
      item("Recovery file", "It opens the wallet if you forget the password. Changing the password does not change this file.", get),
      item("Waiting payments", "If a payment was cut off, this finds out whether it went through.", settle),
      item("Lock the wallet", "You need the password again before you can pay or change anything.", h("button", { type: "button", class: "btn", onclick: lockNow }, "Lock now"))))),
    update() {},
  };
}

function lockNow() {
  online.lock();
  forms = {};
  checkComputer();
}

function signerSwitch() {
  const flip = h("button", { type: "button", class: "btn", onclick: () => busy(flip, "Working", async () => {
    await device.call(vault.address, "signer", { stop: computer.wallet.signerOnline });
    await new Promise((next) => setTimeout(next, 700));
    await checkComputer();
  }) });
  const settle = h("button", { type: "button", class: "btn", onclick: () => busy(settle, "Checking", async () => {
    const done = await device.call(vault.address, "settle", {});
    toast(done.recovered === false ? "Nothing is waiting" : "Payments updated");
  }) }, "Settle waiting payments");
  const text = h("p", { class: "note" });
  return {
    el: h("section", { class: "band flush" }, h("div", { class: "wrap" }, h("h2", {}, "The signer on your computer"), text, h("div", { class: "row note" }, flip, settle))),
    update() {
      const on = computer.wallet?.signerOnline;
      text.textContent = on ? "It is running. It holds your payment keys and signs when your agent pays." : "It is off, so nothing can be paid.";
      if (!flip.disabled) flip.textContent = on ? "Stop the signer" : "Start the signer";
    },
  };
}

/** Pay or buy, with the same thing as code beside it. */
function payForm() {
  const { address, symbol } = vault;
  const units = symbol ?? "units";
  const first = symbol ? "0.1" : "";
  let buying = false;
  let as = "Terminal";
  const result = h("div", { "aria-live": "polite" });
  const show = (kind, title, ...rest) => {
    result.replaceChildren(h("div", { class: `result ${kind}` }, h("h3", {}, title), ...rest.filter(Boolean)));
    reveal(result);
  };
  const fail = (err) => {
    const waiting = ["PENDING", "NOT_DELIVERED", "NOT_RUNNING"].includes(err.code);
    show(waiting ? "wait" : "bad", err.code && err.code !== "UNKNOWN" ? err.code : "That did not work", h("p", {}, err.message),
      err.code === "RECIPIENT_NOT_ALLOWED" ? h("p", {}, h("a", { href: `#${address}/controls` }, "Approve the address in Controls")) : err.hint && h("p", {}, err.hint),
      waiting && h("p", {}, "Keep the same request ID when you try again, so you cannot pay twice."));
  };

  const to = field("Pay to", null, { id: "to", class: "mono", value: vault.recipients[0] ?? "" });
  const chips = h("div", { class: "chips" });
  const url = field("Address of the paid API", "Any seller that uses x402 or @kleidi/seller. Its address must be on your approved list.", { id: "url", class: "mono", inputmode: "url", placeholder: "https://" });
  const sum = field(`Amount in ${units}`, null, { id: "amount", inputmode: "decimal", value: first });
  const max = field(`Pay at most, in ${units}`, "If the price is higher, nothing is paid.", { id: "max", inputmode: "decimal", value: first });
  const id = field("Request ID", "Your own name for this payment. The same ID is never paid twice from here.", { id: "request", class: "mono", value: newId() });
  const go = h("button", { class: "btn main" });
  const check = h("button", { type: "button", class: "btn", onclick: () => run(check, "Checking", async () => {
    await send(address, "check", { to: to.input.value.trim(), amount: sum.input.value });
    show("ok", "This payment would go through", h("p", {}, "Nothing was paid."));
  }) }, "Check only");

  async function pay() {
    const paid = await send(address, "pay", { to: to.input.value.trim(), amount: sum.input.value, requestId: id.input.value });
    show("ok", `Paid ${sum.input.value} ${units}`, h("p", {}, `Key ${paid.step + 1} on lane ${paid.laneId} signed it and is now used up.`), h("p", {}, h("a", { href: `#${address}/receipt/${paid.txHash}` }, "See the receipt")));
  }
  async function buy() {
    const got = await ask(address, "fetch", { url: url.input.value.trim(), maxPrice: max.input.value, requestId: id.input.value }, (title, text) => show("wait", title, h("p", {}, text)));
    show(got.status < 400 ? "ok" : "bad", got.txHash ? `Paid ${formatAmount(got.amount, symbol)} ${units} and got status ${got.status}` : `Status ${got.status}. Nothing was paid`,
      h("pre", { tabindex: "0" }, got.body || "(empty reply)"), got.truncated && h("p", { class: "soft" }, "The reply is longer than shown."),
      got.txHash && h("p", {}, h("a", { href: `#${address}/receipt/${got.txHash}` }, "See the receipt")));
  }
  /** Do it if the keys are here. If not, say what is needed in the same place. */
  async function run(button, label, task, after) {
    const typed = (buying ? max : sum).input;
    if (!(parseAmount(typed.value, symbol) > 0n)) return typed.focus();
    if (buying && !url.input.value.trim()) return url.input.focus();
    if (!computer.online) {
      result.replaceChildren(connectHelp("make payments"));
      return result.querySelector("input:not([hidden])")?.focus();
    }
    result.replaceChildren();
    go.disabled = check.disabled = true;
    await busy(button, label, async () => {
      await task();
      after?.();
    }, fail);
    go.disabled = check.disabled = false;
    draw();
    await checkComputer();
    update(session);
  }

  const sample = codeBox("", "");
  const kind = tabs(["Pay an address", "Buy from an API"], (name) => {
    buying = name !== "Pay an address";
    result.replaceChildren();
    draw();
  });
  const shape = tabs(["Terminal", "Node.js", "AI agent"], (name) => {
    as = name;
    draw();
  });
  const form = h("form", { novalidate: true, onsubmit: (event) => {
    event.preventDefault();
    if (!go.disabled) run(go, buying ? "Buying" : "Paying", buying ? buy : pay, () => { id.input.value = newId(); });
  } }, to.el, chips, url.el, sum.el, max.el, id.el, h("div", { class: "row" }, go, check));

  function draw() {
    to.el.hidden = chips.hidden = sum.el.hidden = check.hidden = buying;
    url.el.hidden = max.el.hidden = !buying;
    const typed = (buying ? max : sum).input;
    typed.setAttribute("aria-invalid", String(!(parseAmount(typed.value, symbol) > 0n)));
    if (!go.disabled) go.textContent = `${buying ? "Buy for up to" : "Pay"} ${typed.value || "0"} ${units}`;
    const [name, source] = payCode({ buying, to: to.input.value.trim(), url: url.input.value.trim(), amount: typed.value.trim(), requestId: id.input.value.trim(), symbol })[as];
    sample.set(source, name, as !== "Node.js");
  }
  form.addEventListener("input", draw);
  let approved;
  const el = h("section", { class: "band" }, h("div", { class: "wrap" },
    h("div", { class: "intro" }, h("h1", {}, "Pay"), h("p", { class: "soft" }, "Pay from here, or copy the code and pay from your own program. Each payment is signed with a new key, and the vault checks every rule first.")),
    h("div", { class: "work" }, h("div", {}, kind.el, form),
      h("div", {}, result, shape.el, sample, h("p", { class: "note" }, "To run the code, your computer needs this wallet. ", h("a", { href: `#${address}/integrate` }, "Set it up in Integrate"), ".")))));
  kind.choose("Pay an address");
  shape.choose("Terminal");
  return {
    el,
    update() {
      // The wallet was unlocked or connected, so the request for it can go.
      if (computer.online && result.querySelector(".help")) result.replaceChildren();
      if (approved === vault.recipients.join()) return;
      approved = vault.recipients.join();
      if (!to.input.value) to.input.value = vault.recipients[0] ?? "";
      chips.replaceChildren(...vault.recipients.filter((item) => item !== vault.pool).slice(0, 6).map((item) =>
        h("button", { type: "button", title: item, onclick: () => { to.input.value = item; draw(); } }, short(item))));
      draw();
    },
  };
}

/** Use the wallet from a terminal, from code, or from an AI agent. */
function integrateView() {
  forms.integrate ??= integrate();
  forms.integrate.update();
  return [forms.integrate.el];
}

function integrate() {
  const { address, symbol } = vault;
  const units = symbol ?? "units";
  const own = online.has(address);
  const place = h("div");
  const others = h("div");
  const command = codeBox("Terminal", "");
  const nameOfFile = (lane) => `kleidi-connection-${address.slice(0, 5)}-${lane}.json`;
  const setCommand = (lane) => command.set(`npx kleidi connect ~/Downloads/${nameOfFile(lane)}\n`);
  const saveFile = (file) => {
    download(nameOfFile(file.lane), JSON.stringify(file, null, 2));
    setCommand(file.lane);
  };

  const budget = field(`Most this computer may spend a day, in ${units}`, "It also counts towards the wallet’s own daily limit.", { id: "computer-budget", inputmode: "decimal", value: symbol ? "5" : "" });
  const problem = h("p", { class: "warn", role: "alert" });
  const said = h("p", { class: "soft", role: "status" });
  const make = h("button", { class: "btn main" }, "Download the connection file");
  const form = h("form", { novalidate: true, onsubmit: (event) => {
    event.preventDefault();
    problem.textContent = "";
    if (!(parseAmount(budget.input.value, symbol) > 0n)) {
      problem.textContent = "Enter an amount above zero.";
      return budget.input.focus();
    }
    said.textContent = "Adding a payment lane for your computer. This takes up to half a minute.";
    busy(make, "Working", async () => {
      const file = await online.call(address, "connect", { budget: budget.input.value.trim() });
      saveFile(file);
      said.textContent = "Downloaded. Keep it private, and delete it when your computer is connected.";
      const next = await loadVault(address);
      if (vault?.address === address) vault = next;
      await checkComputer();
    }, (err) => {
      said.textContent = "";
      problem.textContent = `${err.message} ${err.hint ?? ""}`;
    });
  } }, budget.el, problem, h("div", { class: "row" }, make), said);

  const item = (title, ...rest) => h("li", {}, h("h3", {}, title), ...rest);
  const soft = (text) => h("p", { class: "soft" }, text);
  const setup = own
    ? h("ol", { class: "steps" },
      item("Install Kleidi", soft("You need Node.js 22 or newer. This makes a new folder for your project."), codeBox("Terminal", INSTALL)),
      item("Get a key for this computer", soft("Your computer gets its own payment key and daily budget for this same wallet. The owner keys stay here, so nothing on that computer can change your rules."), place, others),
      item("Connect", soft("Run this in the project folder. Change the path if your browser saved the file somewhere else."), command))
    : h("ol", { class: "steps" },
      item("Use the folder that has this wallet", soft("Its keys are on your computer, in the folder where you made it. Open a terminal there and install the packages."), codeBox("Terminal", "npm install kleidi @kleidi/sdk @kleidi/mcp\nnpx kleidi start\n")));

  const steps = h("ol", { class: "steps" });
  const all = guides({ to: vault.recipients[0] ?? "G...", symbol, own, links: { controls: `#${address}/controls`, pay: `#${address}/pay` } });
  const kinds = tabs(Object.keys(all), (name) => steps.replaceChildren(...all[name]));
  kinds.choose("Claude");
  setCommand(1);
  let shownLock;
  return {
    el: h("section", { class: "band" }, h("div", { class: "wrap" },
      h("div", { class: "intro" }, h("h1", {}, "Integrate"), h("p", { class: "soft" }, "Use this wallet from your terminal, your own code, or an AI agent like Claude. Every payment shows up here.")),
      h("div", { class: "narrow" }, h("h2", {}, "Set up your computer"), setup, h("h2", {}, "Use it"), kinds.el, steps))),
    update() {
      if (!own) return;
      const open = !!computer.online;
      if (shownLock !== open) place.replaceChildren(open ? form : unlockBox("connect a computer"));
      shownLock = open;
      const lanes = (computer.wallet?.computers ?? []).map((id) => vault.lanes.find((lane) => lane.id === id)).filter(Boolean);
      form.hidden = vault.lanes.length >= 8;
      others.replaceChildren(...(lanes.length ? [h("h4", {}, "Computers with a key"), h("ul", { class: "who" }, lanes.map((lane) => {
        const again = h("button", { type: "button", class: "quiet", onclick: () => busy(again, "Working", async () => saveFile(await online.call(address, "connect", { lane: lane.id }))) }, "Download the file again");
        return h("li", {}, h("span", {}, `Lane ${lane.id}, ${amount(lane.spentToday, false)} of ${amount(lane.budget)} used today`), again);
      })), h("p", { class: "note" }, "Use each file on one computer only. To cut off every computer, choose Replace the keys in ", h("a", { href: `#${address}/controls` }, "Controls"), ".")] : []));
    },
  };
}

/** What a purchase brought back, or a way to collect it. */
function deliveryView(own, got) {
  if (got) {
    return h("section", { class: "keys" }, h("div", { class: "head" }, h("h2", {}, "What you received"), copyButton("Copy", got.body, "Reply", "btn")),
      h("pre", { class: "got", tabindex: "0" }, got.body || "(empty reply)"), got.truncated && h("p", { class: "note" }, "The reply is longer than shown."));
  }
  const { address } = vault;
  const problem = h("p", { class: "warn", role: "alert" });
  const collect = h("button", { type: "button", class: "btn main", onclick: () => busy(collect, "Asking the seller", async () => {
    await online.call(address, "fetch", { url: own.url, requestId: own.requestId, again: true });
    await checkComputer();
  }, (err) => { problem.textContent = err.message; }) }, "Get what I paid for");
  return h("section", { class: "keys" }, h("h2", {}, "Not received yet"), h("p", { class: "note" }, "You paid, but the seller’s reply is not saved here. Ask for it again. You will not pay twice."), problem, h("div", { class: "row note" }, collect));
}

function receiptView(hash) {
  const item = newest().find((one) => one.hash === hash);
  const back = h("a", { class: "btn", href: link("payments") }, "All payments");
  const own = computer.wallet?.payments?.find((one) => one.txHash === hash);
  if (!item && own?.at > Date.now() - 120_000) {
    // It is paid, but Stellar's server takes a few seconds to list it.
    setTimeout(() => { shown = ""; update(session); }, 2000);
    return page("Receipt", null, h("div", { class: "empty" }, h("p", {}, "Paid. The receipt will be here in a few seconds.")));
  }
  if (!item) {
    return page("Receipt", null, h("div", { class: "empty" }, h("p", {}, complete ? "This payment is not in the last week of this vault." : "Looking for this payment…"),
      h("a", { href: `https://stellar.expert/explorer/testnet/tx/${hash}`, rel: "noreferrer" }, "Look for it on stellar.expert"), back));
  }
  const { proof } = item;
  const got = own && computer.wallet.deliveries?.[own.requestId];
  const number = keyNumbers().get(item.id);
  return [h("section", { class: "band" }, h("div", { class: "wrap" },
    h("div", { class: "actions" }, back, copyButton("Copy link", location.href, "Link", "btn"), h("button", { type: "button", class: "btn", onclick: () => print() }, "Print or save as PDF")),
    h("article", { class: "receipt" },
      h("div", { class: "sum" }, h("div", {}, h("h1", {}, item.out ? "Paid" : "Received"), h("p", {}, amount(item.amount))), proof?.keyHash && keySvg(proof.keyHash, "The one-time key that signed this payment")),
      facts([
        own && ["Request ID", h("span", { class: "mono" }, own.requestId)],
        (own?.url || got) && ["Bought from", h("span", { class: "mono" }, own.url ?? got.url)],
        ["Date", new Date(item.at).toLocaleString(undefined, { dateStyle: "long", timeStyle: "medium" })],
        ["To", ...address(item.to)],
        ["From", ...address(item.from)],
        proof?.keyHash && ["Signed with", `${number ? `Key ${number}, lane` : "Lane"} ${proof.lane}. Now retired.`],
        proof?.keyHash && ["Key fingerprint", h("span", { class: "mono" }, proof.keyHash)],
        proof?.keyHash && ["Next key fingerprint", h("span", { class: "mono" }, proof.nextKeyHash), h("br"), h("span", { class: "soft" }, "Fingerprints are safe to share. They are not private keys.")],
        proof && ["Network fee", `${(Number(proof.fee) / 1e7).toFixed(7).replace(/0+$/, "").replace(/\.$/, "")} XLM, paid by `, ...address(proof.payer)],
        ["Transaction", h("span", { class: "mono" }, item.hash), copyButton("Copy", item.hash, "Transaction")],
        ["Ledger", item.ledger.toLocaleString()],
        ["Network", "Stellar testnet. Test money only."],
        ["Proof", h("a", { href: `https://stellar.expert/explorer/testnet/tx/${item.hash}`, rel: "noreferrer" }, "See this payment on stellar.expert")],
      ])),
    (own?.url || got) && online.has(vault.address) && deliveryView(own, got),
    item.out && !own && account.user() && h("p", { class: "note" }, `Your own name for the payment, the request ID, is not on Stellar. It shows here when your ${online.has(vault.address) ? "wallet is unlocked" : "computer is connected"}.`)))];
}

function page(title, intro, ...children) {
  return [h("section", { class: "band" }, h("div", { class: "wrap" }, h("div", { class: "intro" }, h("h1", {}, title), intro && h("p", { class: "soft" }, intro)), children))];
}

// ---------- drawing ----------

function header(current) {
  const user = account.user();
  const tabs = $("tabs");
  tabs.hidden = !vault || !user;
  tabs.replaceChildren(...(tabs.hidden ? [] : Object.entries(VIEWS).map(([name, [label]]) => h("a", { href: link(name), "aria-current": name === current && "page" }, icon(name), label))));
  $("notices").replaceChildren();
  if (!user) return $("account").replaceChildren(...(account.ready && vault ? [h("a", { href: "#" }, "Log in")] : []));
  const pick = linked.length > 1 && vault && h("select", { "aria-label": "Vault", onchange: () => { location.hash = `${pick.value}/wallet`; } },
    linked.map((item) => h("option", { value: item.address, selected: item.address === vault.address }, item.name || short(item.address))));
  $("account").replaceChildren(...[
    vault && (pick || h("span", { class: "who-am-i" }, nameOf(vault.address))),
    h("a", { href: "#account" }, "Account"),
    h("button", { type: "button", class: "btn", onclick: logOut }, "Log out"),
  ].filter(Boolean));
}

let shown = "";
function render() {
  if (!vault) return;
  const [address, view = "wallet", detail] = location.hash.slice(1).split("/");
  if (address !== vault.address) return;
  const known = Object.hasOwn(VIEWS, view) ? view : "wallet";
  const receipt = view === "receipt" && /^[0-9a-f]{64}$/.test(detail ?? "");
  const current = receipt ? "payments" : known;
  // Draw only when something changed, so a selection or a focused button is not lost.
  const next = JSON.stringify([location.hash, vault, newest(), complete, trouble?.message, linked, computer, Math.floor(Date.now() / 60_000)], (key, value) => (typeof value === "bigint" ? String(value) : value));
  if (next === shown && main.dataset.vault === vault.address) return;
  const moved = main.dataset.at !== location.hash || main.dataset.vault !== vault.address;
  shown = next;
  main.dataset.vault = vault.address;
  main.dataset.at = location.hash;
  document.title = `${receipt ? "Receipt" : VIEWS[current][0]}, Kleidi`;
  header(current);
  $("notices").replaceChildren(...[
    trouble && h("div", { class: "notice" }, h("p", {}, `${trouble.message} This may be out of date. Trying again soon.`)),
    signerNotice(),
    computer.online && computer.wallet.recoverySaved === false && h("div", { class: "notice" }, h("p", {}, "You have not saved your recovery file. Without it, a forgotten password means a lost wallet."), h("a", { class: "btn", href: link("controls") }, "Save it in Controls")),
    vault.recoveryReady && h("div", { class: "notice bad" }, h("p", {}, "Someone started a recovery that replaces every payment key. If it wasn’t you, cancel it in Controls.")),
    vault.frozen && !vault.recoveryReady && h("div", { class: "notice bad" }, h("p", {}, "The vault is frozen. Nothing can be paid until you unfreeze it in Controls.")),
  ].filter(Boolean));
  const parts = receipt ? receiptView(detail) : VIEWS[known][1]();
  // A form that is already on the page stays where it is, with its focus.
  if (moved || parts.length !== main.children.length) main.replaceChildren(...parts);
  else parts.forEach((part, i) => part !== main.children[i] && main.children[i].replaceWith(part));
  if (moved) scrollTo(0, 0);
}

let loadedFor;
async function loadLinked() {
  const [list] = await Promise.all([account.vaults(), online.refresh()]);
  linked = [...list, ...online.addresses().filter((address) => !list.some((item) => item.address === address)).map((address) => ({ address, name: "" }))];
  loadedFor = account.user()?.id;
}

/** The dashboard on this computer sent the browser here to link its wallet. */
async function finishConnect(text) {
  main.dataset.vault = "";
  main.replaceChildren(h("p", { class: "loading" }, "Linking your vault. If your browser asks to reach apps on this computer, allow it."));
  try {
    const wallet = await device.connect(text);
    await account.linkVault(wallet.vault, "");
    sessionStorage.removeItem("kleidi-connect");
    await loadLinked();
    vault = undefined;
    toast("Your vault is linked");
    location.replace(`#${wallet.vault}/wallet`);
  } catch (err) {
    if (err.code === "LOGGED_OUT") {
      sessionStorage.setItem("kleidi-connect", text);
      return showLogin();
    }
    header();
    message("Your vault is not linked yet", `${err.message} Keep the terminal with Kleidi open. Safari does not allow this connection, so use Chrome, Edge or Firefox.`,
      h("button", { type: "button", class: "btn main", onclick: () => finishConnect(text) }, "Try again"), h("a", { class: "btn", href: "#link" }, "Other ways to link"));
  }
}

async function go() {
  let [address, view] = location.hash.slice(1).split("/");
  if (address.startsWith("connect=")) {
    // Keep it while they log in, and take it out of the address bar and history.
    sessionStorage.setItem("kleidi-connect", address.slice(8));
    history.replaceState(null, "", "#link");
    address = "link";
  }
  const user = account.user();
  // A receipt can be shared with anyone, because everything on it is public.
  const shared = view === "receipt" && contractBytes(address);
  if (!user && !shared) {
    session++;
    vault = undefined;
    return showLogin();
  }
  if (user && loadedFor !== user.id) {
    try {
      await loadLinked();
    } catch (err) {
      if (err.code === "LOGGED_OUT") return showLogin();
      header();
      return message("Your account could not be opened", err.message, h("button", { type: "button", class: "btn main", onclick: go }, "Try again"));
    }
  }
  const waiting = user && sessionStorage.getItem("kleidi-connect");
  if (waiting) {
    sessionStorage.removeItem("kleidi-connect");
    return finishConnect(waiting);
  }
  if (address === "account") return showAccount();
  if (address === "link") return showLink();
  if (address === "create") return showCreate();
  if (!address) {
    // Making a wallet comes right after the login. A vault that is only linked does not replace it.
    const mine = online.addresses();
    if (!mine.length) return showCreate();
    const last = store.get("kleidi-open");
    const first = linked.some((item) => item.address === last) ? last : mine[0];
    return location.replace(`#${first}/wallet`);
  }
  if (!contractBytes(address)) return message("That link is not complete", "It does not hold a full vault address.", h("a", { class: "btn", href: "#" }, "Your wallet"));
  if (!shared && !linked.some((item) => item.address === address)) return showLink(address);
  if (vault?.address === address) return render();
  return open(address);
}

const tick = () => {
  if (online.lockWhenIdle()) {
    forms = {};
    computer = {};
  }
  if (document.hidden || !vault) return;
  update(session);
  checkComputer();
};
addEventListener("hashchange", go);
go();
setInterval(tick, 15_000);
document.addEventListener("visibilitychange", tick);
