#!/usr/bin/env node
import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { Kleidi, xlm } from "@kleidi/sdk";
import { readAmount, showAmount } from "./amount.ts";
import { readWallet, tokenSymbol } from "./local.ts";

const HELP = `Setup
  kleidi init [options]          create keys, deploy and fund a vault, start the signer
      --recipient <address>      who the agent may pay (repeatable; default: a new test account)
      --max-payment <xlm>        largest single payment (default 5)
      --daily-limit <xlm>        most in 24 hours (default 20)
      --lanes <1-8>              payments that can run at the same time (default 1)
      --recovery-delay <seconds> wait before guardians can replace keys (default 15)
      --network <name>           testnet, futurenet, or standalone (default testnet)
      --rpc-url <url>            use your own RPC server
      --token <usdc | contract>  token to pay with (default XLM)
      --port <port>              signer port (default 8787)
      --no-start                 do not start the signer
  kleidi connect <file> [--port <port>]
                                 use your online wallet on this computer, with the file from
                                 Integrate in the online dashboard
  kleidi start | stop            run or stop the signer in the background
  kleidi signer                  run the signer in this terminal
  kleidi ui [--demo] [--port <port>] [--no-open]
                                 open your dashboard, and create a wallet if you have none
                                 (port 4747 if it is free; --demo uses a pretend wallet)

Payments (amounts: 0.1 or 5xlm, or stroops as a whole number: 10000000 = 1 XLM)
  kleidi status
  kleidi payments [--limit <n>] [--json]      what this computer paid, newest first
  kleidi check <to> <amount>
  kleidi pay <to> <amount> [requestId]
  kleidi fetch <url> <maxPrice> [requestId]   (x402 or @kleidi/seller)
  kleidi receipt <requestId>
  kleidi recover-pending
  kleidi prove <policy> <provider> <requestId>

Look at the rules
  kleidi limits [--json]
  kleidi recipients [--json]                  who the agent may pay
  kleidi lanes [--json]

Agents
  kleidi agent [--site <url>] [--print]       add the wallet to .mcp.json for Claude Code and others
                                 (--site lets the agent buy from that site; repeatable)

Owner and guardians
  kleidi limits [--max-payment <xlm>] [--daily-limit <xlm>]
  kleidi allow <address...>
  kleidi disallow <address...>
  kleidi set-policy <maxPayment> <dailyLimit> <recipient...>
      (replaces the whole recipient list; include the pool address to keep deposits)
  kleidi add-lane [laneId] [--budget <xlm>]   (default: the next free lane, 20 a day)
  kleidi freeze | unfreeze
  kleidi freeze-conflict
  kleidi recover | cancel-recovery

Owner and guardian actions are not available through the agent interface.`;

function print(value: unknown) {
  console.log(JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
}

async function runInit(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      recipient: { type: "string", multiple: true, default: [] },
      "max-payment": { type: "string", default: "5" },
      "daily-limit": { type: "string", default: "20" },
      "recovery-delay": { type: "string", default: "15" },
      lanes: { type: "string", default: "1" },
      network: { type: "string" },
      "rpc-url": { type: "string" },
      token: { type: "string" },
      port: { type: "string", default: "8787" },
      "no-start": { type: "boolean", default: false },
    },
  });
  const wholeNumber = (name: string, text: string) => {
    if (!/^\d+$/.test(text)) throw new Error(`--${name} must be a whole number`);
    return Number(text);
  };
  const { init } = await import("./init.ts");
  const made = await init({
    network: values.network,
    rpcUrl: values["rpc-url"],
    token: values.token,
    recipients: values.recipient,
    maxPayment: xlm(values["max-payment"]),
    dailyLimit: xlm(values["daily-limit"]),
    recoveryDelay: wholeNumber("recovery-delay", values["recovery-delay"]),
    lanes: wholeNumber("lanes", values.lanes),
    port: wholeNumber("port", values.port),
    log: (message) => console.error(`- ${message}`),
  });
  if (!values["no-start"]) {
    console.error("- Starting the signer");
    const { startSigner } = await import("./process.ts");
    await startSigner();
  }
  console.log(`
Your wallet is ready on ${made.network}.

  Vault      ${made.vaultAddress}
  Can pay    ${made.recipients.join(", ")}${made.testRecipient ? " (a new test account)" : ""}
  Keys       ${made.secrets}

Try a payment of 0.1 XLM:
  npx kleidi pay ${made.recipients[0]} 0.1

Add .secrets to .gitignore. The owner and guardian keys are in that folder too.
Move them to other devices before the wallet matters to you.`);
}

async function runConnect(argv: string[]) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { port: { type: "string" } } });
  if (!positionals[0]) throw new Error("usage: kleidi connect <file>");
  if (values.port !== undefined && !/^\d+$/.test(values.port)) throw new Error("--port must be a whole number");
  const { connectWallet } = await import("./connect.ts");
  const made = await connectWallet(positionals[0], values.port === undefined ? undefined : Number(values.port));
  const { startSigner } = await import("./process.ts");
  await startSigner();
  console.log(`
This computer can now pay from your online wallet.

  Vault      ${made.vault}
  Can pay    ${made.recipients.join(", ")}
  Lane       ${made.lane}, up to ${showAmount(made.budget, tokenSymbol(made))} a day
  Keys       ${made.secrets}

Try a payment of 0.1 XLM:
  npx kleidi pay ${made.recipients[0]} 0.1

You can delete ${positionals[0]} now. The owner and guardian keys
stay in your online wallet, so nothing here can change your rules.`);
}

/** Open a link in the default browser. Failing is fine, because the link is printed as well. */
function openBrowser(url: string) {
  const { platform, env } = process;
  if (env.SSH_CONNECTION || (platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY)) return;
  const [command, args] =
    platform === "darwin" ? ["open", [url]] : platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : ["xdg-open", [url]];
  const child = spawn(command as string, args as string[], { stdio: "ignore", detached: true });
  child.on("error", () => undefined);
  child.unref();
}

async function runUi(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: { port: { type: "string" }, demo: { type: "boolean", default: false }, "no-open": { type: "boolean", default: false } },
  });
  if (values.port !== undefined && !/^\d+$/.test(values.port)) throw new Error("--port must be a whole number");
  const { startUi } = await import("./ui.ts");
  const ui = await startUi({ port: values.port === undefined ? undefined : Number(values.port), demo: values.demo, open: values["no-open"] ? undefined : openBrowser });
  console.log(`Kleidi dashboard${ui.demo ? " (demo wallet, no real payments)" : ""}

  ${ui.url}

Your browser should open by itself. If not, open this link. Keep it private: it can make
payments within your limits. Press Ctrl+C to stop.`);
  if (!values["no-open"] && process.stdout.isTTY) openBrowser(ui.ticketUrl());
  await new Promise((resolve) => ui.server.on("close", resolve));
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  switch (cmd) {
    case "init":
      return runInit(args);
    case "connect":
      return runConnect(args);
    case "ui":
      return runUi(args);
    case "start":
      return print(await (await import("./process.ts")).startSigner());
    case "stop":
      return print(await (await import("./process.ts")).stopSigner());
    case "add-lane":
      return (await import("./manage.ts")).addLane(args);
    case "payments":
      return (await import("./manage.ts")).payments(args);
    case "recipients":
      return (await import("./manage.ts")).recipients(args);
    case "lanes":
      return (await import("./manage.ts")).lanes(args);
    case "limits":
      return (await import("./manage.ts")).limits(args);
    case "allow":
      return (await import("./manage.ts")).allow(args, true);
    case "disallow":
      return (await import("./manage.ts")).allow(args, false);
    case "agent":
      return (await import("./manage.ts")).agent(args);
    case "recover":
      return print(await (await import("./ops.mjs")).guardianRecover());
    case "cancel-recovery":
      return print(await (await import("./ops.mjs")).cancelRecovery());
    case "freeze":
      return print(await (await import("./ops.mjs")).ownerFreeze());
    case "unfreeze":
      return print(await (await import("./ops.mjs")).ownerUnfreeze());
    case "freeze-conflict":
      return print(await (await import("./ops.mjs")).conflictFreeze());
    case "set-policy": {
      const [maxPayment, dailyLimit, ...recipients] = args;
      if (!maxPayment || !dailyLimit || !recipients.length) {
        throw new Error("usage: kleidi set-policy <maxPayment> <dailyLimit> <recipient...>");
      }
      const { setPolicy } = await import("./ops.mjs");
      return print(
        await setPolicy({ maxPayment: amountOf(maxPayment), dailyLimit: amountOf(dailyLimit), recipients }),
      );
    }
    case "status":
    case "check":
    case "pay":
    case "fetch":
    case "receipt":
    case "recover-pending":
    case "prove":
      return payment(cmd, args);
    default:
      console.log(HELP);
      if (cmd && !["help", "--help", "-h"].includes(cmd)) throw new Error(`unknown command: ${cmd}`);
  }
}

/** An amount someone typed. A very small one is probably a mistake, so say what it means. */
function amountOf(text: string): bigint {
  const symbol = tokenSymbol(readWallet());
  const value = readAmount(text, symbol);
  if (symbol && /^\d+$/.test(text) && value > 0n && value < 10_000n) {
    console.error(`note: ${text} means ${text} stroops, which is ${showAmount(value, symbol)}. For coins, type ${text}${symbol.toLowerCase()}`);
  }
  return value;
}

async function payment(cmd: string, args: string[]) {
  const wallet = await Kleidi.load();
  if (cmd === "status") return print(await wallet.status());
  if (cmd === "recover-pending") return print(await wallet.recoverPending());
  if (cmd === "receipt") {
    if (!args[0]) throw new Error("usage: kleidi receipt <requestId>");
    return print(await wallet.receipt(args[0]));
  }
  if (cmd === "prove") {
    const [policy, provider, requestId] = args;
    if (!policy || !provider || !requestId) {
      throw new Error("usage: kleidi prove <policy> <provider> <requestId>");
    }
    return print(await wallet.prove(policy, { provider, requestId }));
  }
  const [target, amount, requestId] = args;
  if (!target || !amount) throw new Error(`usage: kleidi ${cmd} <${cmd === "fetch" ? "url" : "to"}> <amount>`);
  if (cmd === "fetch") {
    const res = await wallet.fetch(target, { maxPrice: amountOf(amount), requestId });
    console.error(`status ${res.status}`);
    return console.log(await res.text());
  }
  if (cmd === "check") return print(await wallet.check({ to: target, amount: amountOf(amount) }));
  return print(await wallet.pay({ to: target, amount: amountOf(amount), requestId }));
}

if (process.argv[2] === "signer") {
  (await import("@kleidi/signer/run")).runSigner();
} else {
  // snarkjs keeps worker threads open after a proof, so exit explicitly.
  main().then(
    () => process.exit(0),
    (err) => {
      console.error(err.code ? `${err.code}: ${err.message}` : (err.message ?? err));
      if (err.hint) console.error(err.hint);
      if (err.requestId) console.error(`requestId: ${err.requestId}`);
      process.exit(1);
    },
  );
}
