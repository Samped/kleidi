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

// ---------- keys ----------

const fingerprint = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
const key = keySvg("", "A one-time key that changes shape");
$("key").append(key);
key.cut(fingerprint());
// Change the key a few times, then rest.
if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
  let turns = 0;
  const turning = setInterval(() => {
    if (document.hidden) return;
    key.cut(fingerprint());
    if (++turns === 8) clearInterval(turning);
  }, 2800);
}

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
