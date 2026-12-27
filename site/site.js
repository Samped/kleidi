import { keySvg } from "./key.js";

const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  node.textContent = text;
  if (cls) node.className = cls;
  return node;
};

let timer;
async function copy(text) {
  let said = "Copied";
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    said = "Could not copy. Select the text instead";
  }
  $("toast").textContent = said;
  $("toast").classList.add("show");
  clearTimeout(timer);
  timer = setTimeout(() => $("toast").classList.remove("show"), 1600);
}

// ---------- the rules, to play with ----------
// The checks the contract makes, simplified. Amounts are in tenths of a USDC.

const fingerprint = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
const ONE = 50;
const DAY = 100;
const money = (tenths) => (tenths / 10).toString();
let state;
const key = keySvg("", "A one-time key. It changes shape after every payment");
$("key").append(key);

const moves = [
  { label: "Buy a forecast, 0.1", to: "weather-api", amount: 1 },
  { label: "Steal the last key", to: "weather-api", amount: 1, stolen: true },
  { label: "Order images, 4", to: "image-studio", amount: 40 },
  { label: "Pay a stranger, 1", to: "stranger", amount: 10 },
  { label: "Spend 50 at once", to: "image-studio", amount: 500 },
];

function draw() {
  $("spent").textContent = `${money(state.spent)} of ${money(DAY)} USDC used`;
  $("keyno").textContent = `Key ${state.key} is next`;
  $("reset").hidden = state.spent === 0;
}

function reset() {
  state = { spent: 0, key: 1 };
  key.cut(fingerprint());
  for (const gate of $("gates").children) gate.className = "";
  $("verdict").textContent = "Buy something first, then steal the key it used. Nothing real is spent here.";
  draw();
}

function judge(move) {
  if (move.stolen) return [0, state.key === 1 ? "Stopped. No key has been used yet, and a made-up one won’t work." : `Stopped. You have key ${state.key - 1}, but it already signed a payment and never works again.`];
  if (!["weather-api", "image-studio"].includes(move.to)) return [1, `Stopped. ${move.to} is not on the approved list, so no money moved.`];
  if (move.amount > ONE) return [2, `Stopped. ${money(move.amount)} USDC is over the limit for one payment.`];
  if (state.spent + move.amount > DAY) return [3, `Stopped. That would go over ${money(DAY)} USDC in 24 hours.`];
  return [4, `Paid ${money(move.amount)} USDC to ${move.to}. Key ${state.key} is used up and a new one is ready.`];
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
async function play(move) {
  const gates = [...$("gates").children];
  const pause = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 260;
  for (const button of $("moves").children) button.disabled = true;
  $("reset").disabled = true;
  for (const gate of gates) gate.className = "";
  $("verdict").textContent = "Checking";
  const [stop, text] = judge(move);
  for (let i = 0; i < Math.min(stop + 1, 4); i++) {
    await wait(pause);
    gates[i].className = i === stop ? "stop" : "pass";
  }
  if (stop === 4) {
    state.spent += move.amount;
    state.key += 1;
    key.cut(fingerprint());
  }
  draw();
  $("verdict").textContent = text;
  for (const button of $("moves").children) button.disabled = false;
  $("reset").disabled = false;
}

for (const move of moves) {
  const button = el("button", move.label);
  button.type = "button";
  button.addEventListener("click", () => play(move));
  $("moves").append(button);
}
$("reset").addEventListener("click", reset);
reset();

for (const [id, print] of [["k-used", "9c2f70d1b84e3a65"], ["k-now", "4be7a1903cf582d6"], ["k-next", "d15830e6fa94c27b"]]) {
  $(id).append(keySvg(print.repeat(4)));
}

// ---------- code ----------

const samples = {
  Pay: `import { Kleidi, usdc } from "@kleidi/sdk";

const wallet = await Kleidi.load();

const payment = await wallet.pay({
  to: "G...", // an address you approved
  amount: usdc("0.1"),
  requestId: "order-1001", // never paid twice
});

console.log("paid", payment.hash);`,
  "Buy from an API": `import { Kleidi, usdc } from "@kleidi/sdk";

const wallet = await Kleidi.load();

// Pays only if the API asks, and never above maxPrice.
const response = await wallet.fetch("https://api.example.com/data", {
  maxPrice: usdc("0.1"),
  requestId: "report-42",
});

console.log(await response.json());`,
  "Give to an agent": `{
  "mcpServers": {
    "kleidi": {
      "command": "npx",
      "args": ["--no", "kleidi-mcp"],
      "env": { "KLEIDI_HOME": "/path/to/my-agent" }
    }
  }
}`,
  "Charge for an API": `import express from "express";
import { requirePayment, usdc } from "@kleidi/seller";

const app = express();
const paywall = requirePayment({
  price: usdc("0.1"),
  token: "usdc",
  recipient: "G...", // your address
});

app.get("/data", paywall, (req, res) => {
  res.json({ data: "paid content" });
});

app.listen(3000);`,
};

let current;
function show(name) {
  current = name;
  const source = samples[name];
  const parts = [];
  let last = 0;
  for (const match of source.matchAll(/((?<!:)\/\/[^\n]*)|("[^"\n]*")|\b(import|from|const|await)\b/g)) {
    parts.push(source.slice(last, match.index), el("span", match[0], match[1] ? "c" : match[2] ? "s" : "w"));
    last = match.index + match[0].length;
  }
  $("sample").replaceChildren(...parts, source.slice(last));
  for (const tab of $("tabs").children) if (tab.className !== "copy") tab.setAttribute("aria-pressed", String(tab.textContent === name));
}
for (const name of Object.keys(samples)) {
  const tab = el("button", name);
  tab.type = "button";
  tab.addEventListener("click", () => show(name));
  $("tabs").append(tab);
}
const copyCode = el("button", "Copy", "copy");
copyCode.type = "button";
copyCode.addEventListener("click", () => copy(samples[current]));
$("tabs").append(copyCode);
show("Pay");

for (const [what, command] of [
  ["Install", "npm install kleidi @kleidi/sdk"],
  ["Create the wallet", "npx kleidi init"],
  ["Open the dashboard", "npx kleidi ui"],
]) {
  const row = document.createElement("li");
  const words = document.createElement("div");
  words.append(el("span", what), el("code", command));
  const button = el("button", "Copy");
  button.type = "button";
  button.setAttribute("aria-label", `Copy: ${command}`);
  button.addEventListener("click", () => copy(command));
  row.append(words, button);
  $("cmds").append(row);
}
