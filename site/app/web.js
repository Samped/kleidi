// The Kleidi web app. People log in with their email and link their vaults. The page reads vaults
// from Stellar. To change something, it asks the Kleidi program on the owner's computer.
// Text from the network only ever goes in as text, never as HTML.

import { controlsView } from "../controls.js";
import { keySvg, miniKey } from "../key.js";
import { ago, busy, copy, field, formatAmount, h, newId, parseAmount, short, toast } from "../shared.js";
import * as account from "./account.js";
import { contractBytes, findTransfers, inTurn, loadProof, loadVault, range, windows } from "./chain.js";
import * as device from "./device.js";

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
/** The Kleidi program on this computer: { online, wallet, error } */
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

// ---------- log in ----------

const box = (...children) => h("section", { class: "band" }, h("div", { class: "wrap card" }, children));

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
  main.replaceChildren(box(
    h("h1", {}, "Log in to Kleidi"),
    h("p", { class: "soft" }, "Enter your email and we’ll send you a code. If you’re new, this also makes your account."),
    h("form", { novalidate: true, onsubmit: (event) => {
      event.preventDefault();
      const address = email.input.value.trim();
      problem.textContent = "";
      if (!/^\S+@\S+\.\S+$/.test(address)) {
        problem.textContent = "Enter your full email address.";
        return email.input.focus();
      }
      busy(next, "Sending", async () => showCode(address, await account.sendCode(address)), (err) => { problem.textContent = err.message; });
    } }, email.el, problem, next)));
  email.input.focus();
}

function showCode(address, sent) {
  const code = field("Code", null, { id: "code", class: "code-input", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "10" });
  const problem = h("p", { class: "warn", role: "alert" });
  const enter = h("button", { class: "btn main" }, "Log in");
  const test = h("p", { class: "test" });
  const showTest = (data) => { test.textContent = account.testing ? `Test login on this computer. No email is sent. Your code is ${data.test_code}` : ""; };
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
  main.replaceChildren(box(
    h("h1", {}, "Check your email"),
    h("p", { class: "soft" }, "We sent a code to ", h("b", {}, address), ". It may be in your spam folder."),
    test,
    h("form", { novalidate: true, onsubmit: (event) => {
      event.preventDefault();
      const value = code.input.value.replace(/\s/g, "");
      problem.textContent = "";
      if (!/^\d{6,10}$/.test(value)) {
        problem.textContent = "Enter the whole code from the email.";
        return code.input.focus();
      }
      busy(enter, "Checking", async () => {
        await account.logIn(address, value);
        await go();
      }, (err) => { problem.textContent = err.message; code.input.select(); });
    } }, code.el, problem, h("div", { class: "row" }, enter, again, h("button", { type: "button", class: "quiet", onclick: showLogin }, "Use another email")))));
  wait();
  code.input.focus();
}

// ---------- account and vaults ----------

const nameOf = (address) => linked.find((item) => item.address === address)?.name || short(address);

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
    h("div", { class: "intro" }, h("h1", {}, linked.length ? "Link another vault" : "Link your vault"), h("p", { class: "soft" }, "Then you can watch it, and change its rules, from here.")),
    h("div", { class: "login" },
      h("div", { class: "new" },
        h("h2", {}, "From your computer"),
        h("p", { class: "note" }, "This links the vault and turns on the controls. It also works if you don’t have a wallet yet."),
        h("ol", {},
          h("li", {}, h("div", {}, "Run this in your wallet’s folder, or in a new empty folder. You need Node.js 22 or newer.",
            h("div", { class: "code" }, h("div", {}, h("code", {}, "npx kleidi ui"), copyButton("Copy", "npx kleidi ui", "Command"))))),
          h("li", {}, h("p", {}, "Your dashboard opens. If you have no wallet, click “Create my wallet”. It’s free and uses test money.")),
          h("li", {}, h("p", {}, "Click “Link to my online account”. You come back here with the vault linked.")))),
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
    const input = h("input", { "aria-label": `Name for ${short(item.address)}`, value: item.name, placeholder: "No name", maxlength: "40" });
    const save = h("button", { type: "button", class: "btn", onclick: () => change(save, "Saving", () => account.renameVault(item.address, input.value.trim())) }, "Save name");
    const remove = h("button", { type: "button", class: "btn", onclick: () => change(remove, "Unlinking", async () => {
      await account.unlinkVault(item.address);
      device.forget(item.address);
      localStorage.removeItem(`kleidi-seen-${item.address}`);
      if (vault?.address === item.address) vault = undefined;
      if (store.get("kleidi-open") === item.address) store.set("kleidi-open", null);
    }) }, "Unlink");
    return h("li", {}, h("div", {}, h("a", { class: "mono", href: `#${item.address}/wallet` }, short(item.address)), h("p", { class: "soft" }, device.known(item.address) ? "Connected to this computer" : "View only in this browser")),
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
    h("div", { class: "head" }, h("h2", {}, "Linked vaults"), h("a", { class: "btn", href: "#link" }, "Link another vault")),
    rows.length ? h("ul", { class: "mine" }, rows) : h("p", { class: "soft" }, "None yet."),
    problem,
    h("section", { class: "keys" }, h("h2", {}, "Delete your account"), h("p", { class: "note" }, "This removes your email and linked vaults from Kleidi. Your vaults stay on Stellar, and the keys on your computer are not touched."), h("p", { class: "note" }, remove)))));
}

// ---------- pages ----------

const VIEWS = { wallet: ["Wallet", walletView], payments: ["Payments", paymentsView], pay: ["Pay", payView], keys: ["Keys", keysView], controls: ["Controls", rulesView] };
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
          ["State", vault.frozen ? "Frozen" : "Working"], ["Your computer", computer.online ? "Connected" : "Not connected"], ["Payments made", String(made)], ["Lanes", String(vault.lanes.length)], ["Can pay", vault.recipients.length === 1 ? "1 address" : `${vault.recipients.length} addresses`],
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

/** What is needed before this page can change anything. */
function connectHelp(what) {
  const known = device.known(vault.address);
  const retry = h("button", { type: "button", class: "btn", onclick: () => busy(retry, "Checking", checkComputer) }, "Check again");
  return h("div", { class: "new help" },
    h("h2", {}, known ? "Kleidi is not answering" : "Connect your computer"),
    h("p", { class: "note" }, known
      ? `${computer.error?.message ?? ""} Start it in your wallet’s folder to ${what}, and keep that terminal open. If your browser asks to reach devices or apps on this computer, allow it.`
      : `Your keys stay on your computer, so it has to be connected to ${what}. Run this in your wallet’s folder, then click “Link to my online account”.`),
    h("div", { class: "code" }, h("div", {}, h("code", {}, "npx kleidi ui"), copyButton("Copy", "npx kleidi ui", "Command"))),
    known && h("p", { class: "note" }, "Still not working? Click “Link to my online account” in your dashboard again. Safari does not allow this connection, so use Chrome, Edge or Firefox."),
    known && h("div", { class: "row note" }, retry));
}

function signerNotice() {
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
    return page("Controls", "The contract enforces these rules. Your agent cannot change them.",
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
  }
  forms.controls ??= controlsView({
    state: () => vault && { ...vault, recovering: !!vault.recoveryReady },
    can: () => computer.wallet?.can ?? { owner: false, guardians: false },
    change: async (action, body, say) => {
      const { address } = vault;
      const done = await device.ask(address, action, body, say);
      const next = await loadVault(address);
      if (vault?.address === address) vault = next;
      checkComputer();
      return done?.readyAt ? `Started. Press “Replace the keys” again after ${new Date(done.readyAt).toLocaleString()} to finish.` : "Done. The vault now follows this.";
    },
    note: h("p", { class: "soft" }, "When you save, Kleidi asks you to approve it on your computer. Freezing works straight away."),
  });
  forms.signer ??= signerSwitch();
  forms.controls.update();
  forms.signer.update();
  return [forms.controls.el, forms.signer.el];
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

function payView() {
  if (!computer.online) return page("Pay", "Pay an approved address, or buy from an API.", connectHelp("make payments"));
  forms.pay ??= payForm();
  return forms.pay;
}

function payForm() {
  const units = vault.symbol ?? "units";
  const start = vault.symbol ? "0.1" : "";
  const { address, symbol } = vault;
  const result = h("div", { "aria-live": "polite" });
  const show = (kind, title, ...rest) => result.replaceChildren(h("div", { class: `result ${kind}` }, h("h3", {}, title), ...rest.filter(Boolean)));
  const fail = (err) => show(["PENDING", "NOT_DELIVERED", "NOT_RUNNING"].includes(err.code) ? "wait" : "bad", err.code && err.code !== "UNKNOWN" ? err.code : "That did not work", h("p", {}, err.message), err.hint && h("p", {}, err.hint));
  const good = (input) => {
    const fine = parseAmount(input.value, symbol) > 0n;
    input.setAttribute("aria-invalid", String(!fine));
    if (!fine) input.focus();
    return fine;
  };

  const to = field("Pay to", null, { id: "to", class: "mono", value: vault.recipients[0] ?? "", list: "approved" });
  const sum = field(`Amount in ${units}`, null, { id: "amount", inputmode: "decimal", value: start });
  const id = field("Request ID", "Your own name for this payment. The same ID is never paid twice.", { id: "request", class: "mono", value: newId() });
  const pay = h("button", { class: "btn main" }, "Pay");
  const check = h("button", { type: "button", class: "btn", onclick: () => good(sum.input) && busy(check, "Checking", async () => {
    await device.call(address, "check", { to: to.input.value, amount: sum.input.value });
    show("ok", "This payment would go through", h("p", {}, "Nothing was paid."));
  }, fail) }, "Check only");
  const payment = h("form", { novalidate: true, onsubmit: (event) => {
    event.preventDefault();
    if (!good(sum.input)) return;
    busy(pay, "Paying", async () => {
      const paid = await device.call(address, "pay", { to: to.input.value, amount: sum.input.value, requestId: id.input.value });
      show("ok", `Paid ${sum.input.value} ${units}`, h("p", {}, `Key ${paid.step + 1} on lane ${paid.laneId} signed it and is now used up.`), h("p", {}, h("a", { href: `#${address}/receipt/${paid.txHash}` }, "See the receipt")));
      id.input.value = newId();
      await checkComputer();
      update(session);
    }, fail);
  } }, h("h2", {}, "Pay an address"), to.el, h("datalist", { id: "approved" }, vault.recipients.map((item) => h("option", { value: item }))), sum.el, id.el, h("div", { class: "row" }, pay, check));

  const url = field("Address of the paid API", "Any seller that uses x402 or @kleidi/seller. Its address must be on your approved list.", { id: "url", class: "mono", inputmode: "url", placeholder: "https://" });
  const max = field(`Pay at most, in ${units}`, "If the price is higher, nothing is paid.", { id: "max", inputmode: "decimal", value: start });
  const buyId = field("Request ID", null, { id: "buy-request", class: "mono", value: newId() });
  const buy = h("button", { class: "btn main" }, "Buy");
  const purchase = h("form", { novalidate: true, onsubmit: (event) => {
    event.preventDefault();
    if (!good(max.input)) return;
    busy(buy, "Buying", async () => {
      const got = await device.ask(address, "fetch", { url: url.input.value.trim(), maxPrice: max.input.value, requestId: buyId.input.value }, (title, text) => show("wait", title, h("p", {}, text)));
      show(got.status < 400 ? "ok" : "bad", got.txHash ? `Paid ${formatAmount(got.amount, symbol)} ${units} and got status ${got.status}` : `Status ${got.status}. Nothing was paid`,
        h("pre", { tabindex: "0" }, got.body || "(empty reply)"), got.truncated && h("p", { class: "soft" }, "The reply is longer than shown."));
      buyId.input.value = newId();
      update(session);
    }, fail);
  } }, h("h2", {}, "Buy from an API"), url.el, max.el, buyId.el, h("div", { class: "row" }, buy));
  return page("Pay", "Your computer signs these, and the vault checks every rule first.", h("div", {}, result), h("div", { class: "work" }, payment, purchase));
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
  const number = keyNumbers().get(item.id);
  return [h("section", { class: "band" }, h("div", { class: "wrap" },
    h("div", { class: "actions" }, back, copyButton("Copy link", location.href, "Link", "btn"), h("button", { type: "button", class: "btn", onclick: () => print() }, "Print or save as PDF")),
    h("article", { class: "receipt" },
      h("div", { class: "sum" }, h("div", {}, h("h1", {}, item.out ? "Paid" : "Received"), h("p", {}, amount(item.amount))), proof?.keyHash && keySvg(proof.keyHash, "The one-time key that signed this payment")),
      facts([
        own && ["Request ID", h("span", { class: "mono" }, own.requestId)],
        own?.url && ["Bought from", h("span", { class: "mono" }, own.url)],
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
    item.out && !own && h("p", { class: "note" }, "Your own name for the payment, the request ID, is not on Stellar. It shows here when your computer is connected.")))];
}

function page(title, intro, ...children) {
  return [h("section", { class: "band" }, h("div", { class: "wrap" }, h("div", { class: "intro" }, h("h1", {}, title), intro && h("p", { class: "soft" }, intro)), children))];
}

// ---------- drawing ----------

function header(current) {
  const user = account.user();
  const tabs = $("tabs");
  tabs.hidden = !vault || !user;
  tabs.replaceChildren(...(tabs.hidden ? [] : Object.entries(VIEWS).map(([name, [label]]) => h("a", { href: link(name), "aria-current": name === current && "page" }, label))));
  $("notices").replaceChildren();
  if (!user) return $("account").replaceChildren(...(account.ready && vault ? [h("a", { href: "#" }, "Log in")] : []));
  const pick = linked.length > 1 && vault && h("select", { "aria-label": "Vault", onchange: () => { location.hash = `${pick.value}/wallet`; } },
    linked.map((item) => h("option", { value: item.address, selected: item.address === vault.address }, item.name || short(item.address))));
  $("account").replaceChildren(...[
    vault && (pick || h("span", { class: "who-am-i" }, nameOf(vault.address))),
    h("a", { href: "#account" }, "Account"),
    h("button", { type: "button", class: "quiet", onclick: logOut }, "Log out"),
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
    vault.recoveryReady && h("div", { class: "notice bad" }, h("p", {}, "Someone started a recovery that replaces every payment key. If it wasn’t you, cancel it in Controls.")),
    vault.frozen && !vault.recoveryReady && h("div", { class: "notice bad" }, h("p", {}, "The vault is frozen. Nothing can be paid until you unfreeze it in Controls.")),
  ].filter(Boolean));
  const parts = receipt ? receiptView(detail) : VIEWS[known][1]();
  // A form that is already on the page stays where it is, with its focus.
  if (moved || parts.length !== main.children.length || parts.some((part, i) => part !== main.children[i])) main.replaceChildren(...parts);
  if (moved) scrollTo(0, 0);
}

let loadedFor;
async function loadLinked() {
  linked = await account.vaults();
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
  if (!address) {
    const last = store.get("kleidi-open");
    const first = linked.find((item) => item.address === last) ?? linked[0];
    return first ? location.replace(`#${first.address}/wallet`) : showLink();
  }
  if (!contractBytes(address)) return message("That link is not complete", "It does not hold a full vault address.", h("a", { class: "btn", href: "#" }, "Your wallet"));
  if (!shared && !linked.some((item) => item.address === address)) return showLink(address);
  if (vault?.address === address) return render();
  return open(address);
}

const tick = () => {
  if (document.hidden || !vault) return;
  update(session);
  checkComputer();
};
addEventListener("hashchange", go);
go();
setInterval(tick, 15_000);
document.addEventListener("visibilitychange", tick);
