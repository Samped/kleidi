// Code to copy: for the payment that is being typed, and for the Integrate page.

import { codeBox, h, parseAmount } from "../shared.js";

const text = JSON.stringify;
/** A value for a terminal. Quoted unless it is plain. */
const shell = (value) => (/^[\w.:/@%+=,-]+$/.test(value) ? value : `"${value.replace(/[\\"$`]/g, "\\$&")}"`);
const moneyName = (symbol) => (symbol === "USDC" ? "usdc" : "xlm");
const money = (amount, symbol) => (symbol ? `${moneyName(symbol)}(${text(amount)})` : `${parseAmount(amount, symbol) ?? 0}n`);
const start = (symbol) => `import { Kleidi${symbol ? `, ${moneyName(symbol)}` : ""} } from "@kleidi/sdk";\n\nconst wallet = await Kleidi.load();\n`;

/** One payment or purchase, as a command, a program, and a message to an agent. */
export function payCode({ buying, to, url, amount, requestId, symbol }) {
  const units = String(parseAmount(amount, symbol) ?? 0n);
  const target = (buying ? url : to) || (buying ? "https://api.example.com/data" : "G...");
  const id = requestId || "order-1001";
  const named = `${amount || "0"} ${symbol ?? "units"}`;
  return {
    Terminal: ["Terminal", `${symbol ? `# ${units} stroops is ${named}\n` : ""}npx kleidi ${buying ? "fetch" : "pay"} ${shell(target)} ${units} ${shell(id)}\n`],
    "Node.js": buying
      ? ["buy.js", `${start(symbol)}\nconst response = await wallet.fetch(${text(target)}, {\n  maxPrice: ${money(amount, symbol)},\n  requestId: ${text(id)},\n});\nconsole.log(await response.text());\n`]
      : ["pay.js", `${start(symbol)}\nconst payment = await wallet.pay({\n  to: ${text(target)},\n  amount: ${money(amount, symbol)},\n  requestId: ${text(id)},\n});\nconsole.log("paid", payment.hash);\n`],
    "AI agent": ["Message to your agent", buying
      ? `Use my Kleidi wallet to get ${target}. Pay at most ${named}. Use the request ID ${id}.`
      : `Use my Kleidi wallet to pay ${named} to ${target}. Use the request ID ${id}.`],
  };
}

/** Tabs that show one thing at a time. */
export function tabs(names, pick) {
  const el = h("div", { class: "seg" }, names.map((name) => h("button", { type: "button", onclick: () => choose(name) }, name)));
  const choose = (name) => {
    for (const tab of el.children) tab.setAttribute("aria-pressed", String(tab.textContent === name));
    pick(name);
  };
  return { el, choose };
}

const step = (title, ...rest) => h("li", {}, h("h3", {}, title), ...rest);
const p = (...parts) => h("p", { class: "soft" }, ...parts);
const mcp = (env) => `{\n  "mcpServers": {\n    "kleidi": {\n      "command": "npx",\n      "args": ["--no", "kleidi-mcp"]${env ? `,\n      "env": ${text(env)}` : ""}\n    }\n  }\n}\n`;

export const INSTALL = "mkdir my-agent && cd my-agent\nnpm init -y && npm pkg set type=module\nnpm pkg set overrides.axios=1.23.0\nnpm install kleidi @kleidi/sdk @kleidi/mcp\n";

/** What to do once the computer has the wallet. `own` is true when only a payment lane is there. */
export function guides({ to, symbol, own, links }) {
  const units = symbol ?? "units";
  const amount = symbol ? "0.1" : "1000000";
  const sample = (buying) => payCode({ buying, to, amount, symbol, requestId: buying ? "report-42" : "order-1001" });
  const box = ([name, source], wrap) => codeBox(name, source, wrap);
  const pay = sample(false);
  const buy = sample(true);
  return {
    Claude: [
      step("Give Claude the wallet", p("Save this as .mcp.json in the same folder. Cursor and other agents that use MCP take the same settings."), box([".mcp.json", mcp()])),
      step("Start Claude Code there", p("Run it in that folder, and allow the kleidi server when it asks."), box(["Terminal", "claude\n"])),
      step("Ask it to pay", p("Claude can see the wallet, check a payment, pay, and read a receipt. It has no tool to change your rules."), box(["Message to Claude", pay["AI agent"][1]], true)),
      own
        ? step("What Claude can reach", p("The folder holds one payment key and no owner key. Even if Claude reads every file, it can only pay addresses you approved, up to this computer’s daily budget."))
        : step("Keep the owner keys away from it", p("This folder also holds your owner and guardian keys, and Claude Code can read files. Move them to another device before the wallet matters to you.")),
      step("Other agent frameworks", p(h("a", { href: "../docs/agents.html" }, "Ready examples"), " for the Claude Agent SDK, OpenAI Agents SDK, LangChain, and Vercel AI SDK.")),
    ],
    Terminal: [
      step("Look at the wallet", box(["Terminal", "npx kleidi status\n"])),
      step("Pay", p(`You type amounts in stroops here. 10000000 stroops is 1 ${symbol ?? "whole token with 7 decimals"}.`), box(pay.Terminal)),
      step("See the receipt", box(["Terminal", "npx kleidi receipt order-1001\n"])),
      step("After a restart", p("The signer holds the payment key and must be running. Start it again if you restarted your computer."), box(["Terminal", "npx kleidi start\n"]), p(h("a", { href: "../docs/cli.html" }, "Every command"))),
    ],
    "Node.js": [
      step("Pay from your code", box(pay["Node.js"])),
      step("Run it", box(["Terminal", "node pay.js\n"])),
      step("Try again safely", p("Keep the same request ID when you try again. Kleidi never pays the same one twice from this computer. Errors have a code and a hint that say what to do. ", h("a", { href: "../docs/errors.html" }, "See the errors"), ".")),
    ],
    "Buy with x402": [
      step("Approve the seller", p("Your vault only pays addresses you approved. Add the seller’s address in ", h("a", { href: links.controls }, "Controls"), ". If you don’t know it, try to buy: the error names it, and nothing is paid."),
        p(`This wallet pays in ${units}, so the seller must accept ${units}.${symbol === "XLM" ? " Many x402 sellers only take USDC." : ""}`)),
      step("Buy from this page", p(h("a", { href: links.payments }, "Open Payments"), " and choose Buy from an API. The reply is kept with the receipt.")),
      step("Buy from the terminal", box(buy.Terminal)),
      step("Buy from your code", box(buy["Node.js"])),
      step("Let Claude buy", p("List the sites it may buy from in .mcp.json, then restart Claude Code. Without the list it cannot buy from any site."), box([".mcp.json", mcp({ KLEIDI_FETCH_ORIGINS: "https://api.example.com" })]), box(["Message to Claude", buy["AI agent"][1]], true)),
    ],
    "Get paid": [
      step("Install", box(["Terminal", "npm install @kleidi/seller express\n"])),
      step("Put a price on your API", p("Kleidi wallets and x402 wallets can both pay it. Your server holds no keys, only the address that gets paid."),
        box(["server.js", `import express from "express";\nimport { requirePayment, xlm } from "@kleidi/seller";\n\nconst app = express();\nconst paywall = requirePayment({\n  price: xlm("0.1"),\n  recipient: "G...", // your address\n});\n\napp.get("/data", paywall, (req, res) => {\n  res.json({ data: "paid content", transaction: req.payment.txHash });\n});\n\napp.listen(3000);\n`])),
      step("Before real buyers arrive", p(h("a", { href: "../docs/sellers.html" }, "The sellers guide"), " shows how to charge in USDC, and how to keep purchases safe when your server restarts.")),
    ],
  };
}
