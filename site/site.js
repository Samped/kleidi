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

// ---------- the key that keeps changing ----------
// Every design is a list of numbers of the same length, so any one can melt into any other.

const POINTS = 144;
const round = (r) => () => r;
const boxy = (r, n) => (t) => r / (Math.abs(Math.cos(t)) ** n + Math.abs(Math.sin(t)) ** n) ** (1 / n);
const sides = (r, count) => (t) => {
  const part = (Math.PI * 2) / count;
  const at = (((t % part) + part) % part) - part / 2;
  return (r * Math.cos(part / 2)) / Math.cos(at);
};
const petals = (r, depth, count) => (t) => r + depth * Math.cos(count * (t - Math.PI));
const slot = (w, high) => (t) => (w * high) / Math.hypot(high * Math.cos(t), w * Math.sin(t));

const flat = Array(13).fill(0);
const designs = [
  { bow: boxy(122, 4), hole: round(42), top: 96, low: 168, teeth: [0.1, 0.5, 0.2, 0.9, 0.7, 0.1, 0.4, 0.8, 0.3, 1, 0.5, 0.3, 0], crown: flat },
  { bow: petals(98, 34, 3), hole: round(27), top: 110, low: 154, teeth: [0, 0, 0, 0, 0, 0, 0, 0, 1.75, 1.75, 0.3, 1.75, 0], crown: flat },
  { bow: sides(136, 6), hole: sides(46, 6), top: 100, low: 166, teeth: [0.2, 0.8, 0.3, 0.6, 0.1, 0.9, 0.5, 0.2, 0.7, 0.3, 0.8, 0.4, 0], crown: [0.6, 0.1, 0.8, 0.3, 0.5, 0.9, 0.2, 0.7, 0.4, 0.8, 0.3, 0.6, 0] },
  { bow: round(124), hole: slot(20, 62), top: 92, low: 172, teeth: [0, 0.3, 0.6, 0.9, 0.6, 0.3, 0, 0.3, 0.6, 0.9, 0.6, 0.3, 0], crown: flat },
  { bow: petals(114, 11, 8), hole: boxy(36, 4), top: 100, low: 160, teeth: [0, 0, 1.2, 1.2, 0, 0, 1.2, 1.2, 0, 0, 1.2, 1.2, 0], crown: flat },
  { bow: boxy(142, 1.3), hole: boxy(48, 1.3), top: 106, low: 160, teeth: [0, 0, 0, 0, 0, 1.5, 0.4, 1.5, 0.4, 1.5, 0.4, 1.5, 0], crown: [0, 0, 0, 0, 0, 1.1, 0.2, 1.1, 0.2, 1.1, 0.2, 1.1, 0] },
];
// Face, lit edge, shaded edge.
const colours = [
  ["#ffcf33", "#ffe78f", "#dea200"],
  ["#ff6f5e", "#ffa99e", "#cf4030"],
  ["#ffffff", "#ffffff", "#b9c4f5"],
  ["#4fe3a8", "#a5f5d3", "#1fae78"],
  ["#ff9fd6", "#ffd0ec", "#d964a8"],
];

const ring = (fn) => Array.from({ length: POINTS }, (_, i) => fn((i / POINTS) * Math.PI * 2));
const numbers = (d) => [...ring(d.bow), ...ring(d.hole), ...d.teeth, ...d.crown, d.top, d.low];

function outline(radii, x, y) {
  return `M${radii.map((r, i) => {
    const t = (i / POINTS) * Math.PI * 2;
    return `${(x + r * Math.cos(t)).toFixed(1)} ${(y + r * Math.sin(t)).toFixed(1)}`;
  }).join("L")}Z`;
}
function shapes(n) {
  const rest = n.slice(POINTS * 2);
  const [top, low] = rest.slice(26);
  const edge = (depths, y, way) => depths.map((depth, i) => {
    const x = 344 + i * 48;
    return [`${x} ${(y + way * depth * 60).toFixed(1)}`, `${x + 30} ${(y + way * depth * 60).toFixed(1)}`];
  }).flat();
  return {
    bow: outline(n.slice(0, POINTS), 140, 133) + outline(n.slice(POINTS, POINTS * 2), 96, 133),
    blade: `M186 ${top}L${edge(rest.slice(13, 26), top, -1).join("L")}L960 ${top}L1000 133L960 ${low}L${edge(rest.slice(0, 13), low, 1).reverse().join("L")}L186 ${low}Z`,
  };
}

const NS = "http://www.w3.org/2000/svg";
const art = document.createElementNS(NS, "svg");
art.setAttribute("viewBox", "60 -315 890 910");
art.setAttribute("role", "img");
art.setAttribute("aria-label", "A key that keeps changing its shape and colour");
const layers = [["m-cast", 26, 34], ["m-shade", 5, 13], ["m-light", -4, -8], ["m-body", 0, 0]].map(([cls, x, y]) => {
  const group = document.createElementNS(NS, "g");
  group.setAttribute("class", cls);
  group.setAttribute("transform", `translate(${x} ${y}) rotate(-45 505 133)`);
  const paths = ["bow", "blade"].map((name) => {
    const path = document.createElementNS(NS, "path");
    path.setAttribute("fill-rule", name === "bow" ? "evenodd" : "nonzero");
    group.append(path);
    return path;
  });
  art.append(group);
  return paths;
});
$("key").append(art);

let now = numbers(designs[0]);
function paintKey() {
  const { bow, blade } = shapes(now);
  for (const [bowPath, bladePath] of layers) {
    bowPath.setAttribute("d", bow);
    bladePath.setAttribute("d", blade);
  }
}
paintKey();

// The keys that came before, as the signer would list them. The fingerprints are made up.
const fingerprint = () => {
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}…${hex.slice(8)}`;
};
let step = 13;
const recent = [];
function note() {
  recent.push([`key ${++step}`, fingerprint()]);
  if (recent.length > 3) recent.shift();
  $("log").replaceChildren(...recent.map(([name, print], i) => {
    const row = document.createElement("li");
    row.append(el("span", name), el("span", print), el("span", i === recent.length - 1 ? "signs next" : "retired"));
    return row;
  }));
}
note();
note();
note();

function change(turn) {
  const from = now;
  const to = numbers(designs[turn % designs.length]);
  const colour = colours[turn % colours.length];
  note();
  ["--k", "--kl", "--ks"].forEach((name, i) => $("show").style.setProperty(name, colour[i]));
  const start = performance.now();
  const frame = (time) => {
    const t = Math.min(1, Math.max(0, (time - start) / 900));
    const ease = t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2;
    now = from.map((value, i) => value + (to[i] - value) * ease);
    paintKey();
    if (t < 1) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
  let turn = 0;
  let visible = true;
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; }).observe(art);
  setInterval(() => visible && !document.hidden && change(++turn), 2400);
}

// ---------- how one key hands over to the next ----------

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
$("copy-init").addEventListener("click", () => copy("npx kleidi init"));
const copyCode = el("button", "copy", "copy");
copyCode.type = "button";
copyCode.addEventListener("click", () => copy(samples[current]));
$("tabs").append(copyCode);
show("Pay");

for (const [what, command] of [
  ["install", "npm install kleidi @kleidi/sdk"],
  ["create the wallet", "npx kleidi init"],
  ["open the dashboard", "npx kleidi ui"],
]) {
  const row = document.createElement("li");
  const words = document.createElement("div");
  const line = el("code", "");
  line.append(el("b", "$ ", "p"), command);
  words.append(el("span", `# ${what}`), line);
  const button = el("button", "copy", "quiet");
  button.type = "button";
  button.setAttribute("aria-label", `Copy: ${command}`);
  button.addEventListener("click", () => copy(command));
  row.append(words, button);
  $("cmds").append(row);
}
