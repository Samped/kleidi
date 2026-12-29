<div align="center">

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="packages/cli/ui/logo.svg">
    <img src="site/logo-light.svg" alt="Kleidi" width="300">
  </picture>
</h1>

**Quantum-resistant payment infrastructure for AI agents on Stellar**

A smart contract vault that changes its key after every payment and enforces your spending policy on chain.

[![npm version](https://img.shields.io/npm/v/kleidi)](https://www.npmjs.com/package/kleidi)

[Website](https://kleidi.vercel.app) · [Quickstart](docs/quickstart.md) · [Documentation](docs/index.md) · [Architecture](ARCHITECTURE.md) · [Security](SECURITY.md) · [Status](#project-status)

</div>

---

## Overview

An AI agent that can spend money is a new kind of risk. It can be tricked by a prompt, it can crash halfway through a payment, and the key it uses can leak.

**Who it is for:** developers who build AI agents that pay for APIs, data, or services, and teams that want to limit what those agents can spend.

Kleidi keeps the money in a contract instead of giving the agent a key. The agent asks for a payment. The contract decides.

- **One key, one payment.** Every payment is signed with a one-time post-quantum key (ML-DSA-65, NIST FIPS 204). The contract then retires that key and accepts only the next one. We call this the [Enigma principle](docs/how-it-works.md).
- **Policy enforced on chain.** Approved recipients, a payment cap, a 24-hour cap, and a freeze are contract rules. Neither the agent nor a bug in your application can bypass them.
- **Safe to retry.** Each payment carries your own `requestId`. The same one is never paid twice, even after a crash or a network failure.
- **Separated authority.** Agents request, the signer signs, the owner sets policy, and two of three guardians can replace every payment key.
- **Works with your stack.** A typed SDK, a CLI, a dashboard, tools for MCP agents, and support for x402 payments as both buyer and seller.

```js
import { Kleidi, xlm } from "@kleidi/sdk";

const wallet = await Kleidi.load();

const payment = await wallet.pay({
  to: "G...",
  amount: xlm("0.1"),
  requestId: "order-1001", // reuse it to retry safely
});
```

## Contents

- [Verify it on Stellar](#verify-it-on-stellar)
- [How to run](#how-to-run)
- [Architecture](#architecture)
- [Security model](#security-model)
- [Packages](#packages)
- [Operations](#operations)
- [Documentation](#documentation)
- [Development](#development)
- [Project status](#project-status)

## Verify it on Stellar

Every wallet has its own vault contract, so there is no single shared contract. This one is a public example on **Stellar testnet**:

| | |
| --- | --- |
| Vault contract | [`CABPBFZEXUP7FO2MZWEUQPIKYKA42G5KCR4NGJ7BZRGGZXVPHAJKT4D3`](https://stellar.expert/explorer/testnet/contract/CABPBFZEXUP7FO2MZWEUQPIKYKA42G5KCR4NGJ7BZRGGZXVPHAJKT4D3) |
| Contract code (SHA-256) | `8f011a5d365bb4ed0be3181b8edf601ba6c45544ad00b35ad6a141782b7066a1`, the same as [`packages/cli/wasm/kleidi_vault.wasm`](packages/cli/wasm/kleidi_vault.wasm) |
| Token | Testnet XLM, `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |

These payments left that vault, each signed with a different one-time key:

| Payment | Transaction |
| --- | --- |
| x402 purchase. The seller and facilitator ran only the official x402 packages | [`bc1602b7…4acde0ee3`](https://stellar.expert/explorer/testnet/tx/bc1602b7cfd05e5434471df40254978ebdeafc76e0537a1d2f0550a4acde0ee3) |
| Direct payment with `kleidi pay` | [`aabb9fbb…0feaca89`](https://stellar.expert/explorer/testnet/tx/aabb9fbb8c88b2a899ce65c20481bb578e27a13ad60cffbe696501a80feaca89) |
| x402 purchase through the public facilitator at x402.org | [`a96a3a07…82547409`](https://stellar.expert/explorer/testnet/tx/a96a3a07626ceed87458678015f1a74988d1a34f59ba3e1ff43e3b9582547409) |

To see a used key refused, run `npm run steal` in the [steps below](#from-source). A refused payment has no transaction, because the contract rejects it before it is sent.

Stellar resets testnet from time to time, which deletes all contracts. If these links stop working, `npx kleidi init` makes a new vault in about 30 seconds.

## Architecture

```mermaid
flowchart LR
  subgraph app["Your environment"]
    agent["AI agent"] --> mcp["@kleidi/mcp<br/>agent tools"]
    code["Your application"] --> sdk["@kleidi/sdk"]
    mcp --> sdk
    sdk <--> signer["Signer<br/>one-time keys"]
  end
  subgraph chain["Stellar"]
    vault["Vault contract<br/>policy and key rotation"] --> token["Token transfer"]
  end
  sdk -- "signed payment" --> vault
  owner["Owner<br/>limits, freeze"] -.-> vault
  guardians["Guardians, 2 of 3<br/>recovery"] -.-> vault
```

For each payment, the vault checks these in order. If any check fails, no money moves and the key is not used up.

1. The vault is not frozen.
2. The key is the current one-time key.
3. The recipient is approved.
4. The amount is within the payment cap, the 24-hour cap, and the lane's daily budget.
5. The ML-DSA-65 signature covers this exact payment and the next key.

It then retires the key and locks in the next one. For payments that run side by side, a vault can have up to eight independent [lanes](docs/how-it-works.md#lanes). The full design is in [ARCHITECTURE.md](ARCHITECTURE.md).

## Security model

| Threat | Control | Enforced by |
| --- | --- | --- |
| Agent tricked by a prompt | Approved recipients, payment cap, and 24-hour cap | Contract |
| A used payment key is stolen | The key is already retired | Contract |
| Duplicate payment after a crash or retry | One payment per `requestId`, recorded before signing | Signer |
| Suspicious activity | The owner freezes all payments | Contract |
| Signer's master seed is stolen | Limits still apply. Guardians replace every payment key | Contract |
| Unauthorized recovery | The owner can cancel during the recovery delay | Contract |
| Future quantum attack on signatures | ML-DSA-65 for payments, owner actions, and guardian actions | Contract |

### Known limitations

These are design facts to include in your risk assessment.

- **Master seed.** Whoever copies it can derive future payment keys, and can pay approved recipients within your limits until you freeze and recover.
- **Owner key.** It can change the limits and cannot be replaced. Keep it away from the machine that runs the agent.
- **Key storage.** Setup writes every key to one `.secrets` folder. [Move the owner and guardian keys](docs/recovery.md#where-to-keep-each-key) to separate devices.
- **Network fees.** The fee accounts use ordinary Ed25519 keys, which are not post-quantum. They cannot move money out of the vault.
- **x402.** These payments depend on a facilitator. The default is a public test service.
- **One token per vault.** An XLM vault cannot pay a USDC seller.

[SECURITY.md](SECURITY.md) lists every trust boundary.

## How to run

You need Node.js 22 or newer and an internet connection. Setup deploys a prebuilt contract, so you do not need Rust or the Stellar CLI. **No environment variables, API keys, or real money are needed.** Optional settings are listed in [Configuration](docs/configuration.md#environment-variables).

### Online

Open **https://kleidi.vercel.app**, choose **Get started**, and log in with your email. You can create a testnet wallet, pay, and see receipts in the browser.

### From source

```bash
git clone https://github.com/Samped/kleidi.git && cd kleidi
npm install

npm run cli -- ui --demo             # look around with a pretend wallet. Ctrl+C to stop

npm run cli -- init                  # real testnet vault with test money. Prints an address it can pay
npm run cli -- pay <that address> 0.1
npm run cli -- lanes                 # the next key has changed
npm run steal                        # sign with the used key. The vault answers BAD_KEY
npm run cli -- pay <that address> 50xlm   # over the limit. Refused
npm run ui                           # your wallet in the browser
```

To buy from a paid API, run `npm run paid-api` in one terminal and `npm run cli -- fetch http://127.0.0.1:8790/data 0.1` in another. `npm run cli -- stop` stops the signer when you are done.

### From npm

```bash
mkdir my-agent && cd my-agent
npm init -y && npm pkg set type=module
npm pkg set overrides.axios=1.23.0
npm install kleidi @kleidi/sdk
npx kleidi init   # creates keys, deploys a vault, adds test funds, starts the signer
npx kleidi ui     # opens your dashboard in the browser
```

The `overrides` line replaces an old version of `axios` that the Stellar SDK asks for and `npm audit` warns about. Run it before you install.

Keys are saved in `.secrets`. Add that folder to `.gitignore` before you commit anything.

[![The Kleidi dashboard in demo mode](site/dashboard.png)](docs/dashboard.md)

| Next step | Guide |
| --- | --- |
| Make your first payment from code | [Quickstart](docs/quickstart.md) |
| Give a wallet to an agent built with the Claude Agent SDK, OpenAI Agents SDK, LangChain, or Vercel AI SDK | [Connect an agent](docs/agents.md) |
| Buy from paid APIs | [Pay x402 sellers](docs/x402.md) |
| Charge for your own API | [Charge for an API](docs/sellers.md) |
| Write tests without keys or a network | [Test without a network](docs/local-mode.md) |

## Packages

| Package | Purpose |
| --- | --- |
| [`@kleidi/sdk`](packages/sdk) | Payments, paid APIs, receipts, typed errors, and a local test wallet |
| [`@kleidi/mcp`](packages/mcp) | Wallet tools for agents. No tool can change policy or read keys |
| [`@kleidi/seller`](packages/seller) | Put a price on an API route and verify payments on Stellar |
| [`@kleidi/signer`](packages/signer) | Derives one-time keys and keeps the payment record |
| [`kleidi`](packages/cli) | Command line and dashboard for setup, payments, and owner actions |
| [`contracts/vault`](contracts/vault) | The Soroban contract that holds funds and enforces policy |

The [private pool and passport](docs/pool-and-passport.md) are experimental and separate from the core wallet.

## Operations

| Task | Command | Authority |
| --- | --- | --- |
| Check balance and limits | `kleidi status` | None |
| Settle a payment with an unknown result | `kleidi recover-pending` | Signer |
| Change limits | `kleidi limits` | Owner |
| Change who can be paid | `kleidi allow`, `kleidi disallow` | Owner |
| Add a lane | `kleidi add-lane` | Owner |
| Stop or resume all payments | `kleidi freeze`, `kleidi unfreeze` | Owner |
| Replace every payment key | `kleidi recover` | 2 of 3 guardians |
| Stop a recovery | `kleidi cancel-recovery` | Owner |

Run them with `npx`, or with `npm run cli -- <command>` in a clone of this repository. The incident steps are in [Freeze and recover](docs/recovery.md).

## Documentation

| Topic | Pages |
| --- | --- |
| Concepts | [How it works](docs/how-it-works.md), [Limits](docs/limits.md), [Freeze and recover](docs/recovery.md) |
| Guides | [Quickstart](docs/quickstart.md), [Dashboard](docs/dashboard.md), [Agents](docs/agents.md), [x402](docs/x402.md), [Sellers](docs/sellers.md), [Local testing](docs/local-mode.md) |
| Reference | [SDK](docs/sdk.md), [Errors](docs/errors.md), [CLI](docs/cli.md), [Configuration](docs/configuration.md) |
| Design | [Architecture](ARCHITECTURE.md), [Security](SECURITY.md), [Message encoding](ENCODING.md) |

To read them as a website with search, run `npm run site` and open http://127.0.0.1:4750/docs/.

## Development

Clone the repository and run `npm install`. Then `npm run cli -- <command>` runs the command line from source, and `npm run ui` opens the dashboard.

Contract work also needs Rust 1.92 or newer with the `wasm32v1-none` target, and Stellar CLI 30 or newer.

| Command | What it does |
| --- | --- |
| `npm run test:quick` | Runs type checks and the JavaScript tests in about 30 seconds. Works in a fresh clone, without Rust |
| `npm test` | Runs type checks and every offline test. The passport and pool tests need proof files that are not in git, so [build those first](docs/pool-and-passport.md) |
| `npm run typecheck` | Checks types only |
| `npm run test:contracts` | Tests the Rust contracts |
| `npm run test:mcp`, `test:crash`, `test:lanes` | Tests agent tools, crash recovery, and parallel payments on testnet, using the wallet in `.secrets` |
| `npm run test:packages` | Installs the built packages in an empty project, as a new user would. Run `npm run build` first |
| `npm run build:vault` | Rebuilds the contract that `init` deploys. Run it after changing the vault |
| `npm run build:site` | Builds the website and docs into `site/dist` |

CI runs type checks, contract tests, and the core package tests on every push and pull request. Rust and TypeScript must produce the same [message encoding](ENCODING.md), which shared test vectors check.

<details>
<summary>Examples, demo, and source deployment</summary>

```bash
npm run paid-api         # a paid API that needs no keys
npm run cli -- fetch http://127.0.0.1:8790/data 0.1
npm run agent            # a scripted agent using the SDK
npm run agent:mcp        # the same agent through MCP

npm run signer           # the signer in this terminal
npm run demo             # a guided demo at http://127.0.0.1:8788
```

`npm run deploy:vault` and `npm run redeploy:vault` build and deploy the vault from source with the Stellar CLI. They use fixed test limits. The [framework examples](examples/frameworks) run from a project that has the packages installed.

</details>

## Project status

Kleidi is a **testnet preview**, version 0.1.4.

| Area | Status |
| --- | --- |
| Network | Stellar testnet. Mainnet is blocked in code |
| Independent security audit | Not done. Required before use with real funds |
| npm packages | [Published](https://www.npmjs.com/package/kleidi), version 0.1.4 |
| Works today | Vault, one-time keys, limits, freeze, recovery, lanes, SDK, CLI, MCP tools, seller package, x402, local and online dashboards |
| Uses pretend data | `ui --demo` and `LocalKleidi`, which are for trying things out and for tests. The key animations on the homepage are illustrations |
| Not yet proven | x402 with USDC, and facilitators other than x402.org and the official package |
| Private pool and passport | Experimental, and not part of the online app. Their zero-knowledge proofs are not quantum-resistant, and the setup is not a production ceremony |

## License

Kleidi is licensed under the [MIT License](LICENSE).

Third-party packages keep their own licenses. A normal install of `kleidi`, `@kleidi/sdk`, `@kleidi/mcp`, or `@kleidi/seller` contains no GPL packages, and `npm run test:packages` checks this. The optional passport and private pool packages use `snarkjs`, `circomlib`, and `circomlibjs`, which are GPL-3.0.
