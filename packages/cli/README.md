<p align="center"><a href="https://github.com/Samped/kleidi"><img src="https://raw.githubusercontent.com/Samped/kleidi/main/site/logo-light.svg" alt="Kleidi" width="260"></a></p>

# kleidi

**A quantum-resistant wallet for AI agents on Stellar. It changes its key after every payment.**

An agent that can spend money can be tricked, can crash halfway through a payment, and can leak its key. Kleidi keeps the money in a smart contract instead. Your agent asks for a payment, and the contract decides.

- **One key, one payment.** Each payment uses a one-time post-quantum key (ML-DSA-65). The contract then retires it, so a stolen used key is worthless.
- **Limits the agent cannot change.** The contract pays only addresses you approve, up to your payment and 24-hour caps.
- **Safe to retry.** The same `requestId` is never paid twice.
- **Works with your stack.** A typed SDK, tools for Claude, OpenAI, LangChain and Vercel AI agents, and x402 payments.

This package is the command line and dashboard. It creates the wallet and runs it.

## Quickstart

You need Node.js 22 or newer.

```bash
mkdir my-agent && cd my-agent
npm init -y && npm pkg set type=module
npm pkg set overrides.axios=1.23.0
npm install kleidi @kleidi/sdk
npx kleidi init
npx kleidi ui
```

`init` creates the keys, deploys your vault on Stellar testnet, adds test money, and starts the signer. `ui` opens your dashboard in the browser, where you can watch the balance, payments, keys, and limits. You can also skip `init` and click **Create my wallet** there. The `overrides` line replaces an old version of `axios` that the Stellar SDK asks for.

Then pay from code:

```js
import { Kleidi, xlm } from "@kleidi/sdk";

const wallet = await Kleidi.load();
await wallet.pay({ to: "G...", amount: xlm("0.1"), requestId: "order-1001" });
```

[![The Kleidi dashboard](https://raw.githubusercontent.com/Samped/kleidi/main/site/dashboard.png)](https://github.com/Samped/kleidi/blob/main/docs/dashboard.md)

## Commands

| Command | What it does |
| --- | --- |
| `kleidi init` | Create and fund a wallet |
| `kleidi ui` | Open your dashboard, and create a wallet if you have none. Add `--demo` to look around without a wallet |
| `kleidi status` | Show the balance and limits |
| `kleidi pay <address> <amount> [requestId]` | Pay an approved address |
| `kleidi fetch <url> <maxPrice> [requestId]` | Get a URL, and pay if it asks |
| `kleidi payments` | List what this computer paid |
| `kleidi limits [--max-payment 5] [--daily-limit 20]` | Show or change the limits |
| `kleidi recipients`, `allow <address>`, `disallow <address>` | Show or change who the agent may pay |
| `kleidi agent` | Add the wallet to `.mcp.json` for Claude Code and other agents |
| `kleidi freeze` | Stop all payments |
| `kleidi recover` | Replace every payment key, using two of three guardians |

Type amounts as `0.1` or `5xlm`. A whole number without a unit is in stroops: 10000000 is 1 XLM. See [every command](https://github.com/Samped/kleidi/blob/main/docs/cli.md).

## Keep your keys safe

Keys are saved in `.secrets`. Add that folder to `.gitignore`, and move the owner and guardian keys to other devices. An agent that can read your files can read them. See [where to keep each key](https://github.com/Samped/kleidi/blob/main/docs/recovery.md#where-to-keep-each-key).

## Packages

| Package | Use it to |
| --- | --- |
| [`@kleidi/sdk`](https://www.npmjs.com/package/@kleidi/sdk) | Pay from your own code |
| [`@kleidi/mcp`](https://www.npmjs.com/package/@kleidi/mcp) | Give an AI agent wallet tools |
| [`@kleidi/seller`](https://www.npmjs.com/package/@kleidi/seller) | Charge for your own API |

[Documentation](https://github.com/Samped/kleidi/blob/main/docs/index.md) · [How it works](https://github.com/Samped/kleidi/blob/main/docs/how-it-works.md) · [Source code](https://github.com/Samped/kleidi)

## Status

Version 0.1 is a testnet preview. It has not been independently audited and refuses to run on mainnet, so use it with test money only. See [Security](https://github.com/Samped/kleidi/blob/main/SECURITY.md).

## License

MIT
