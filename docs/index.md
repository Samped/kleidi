# Introduction

Kleidi is a wallet for AI agents on Stellar. The money sits in a contract, called the vault. Your agent asks for a payment, and the vault decides.

- **The key changes after every payment.** Each payment uses a new post-quantum key that works once. We call this the [Enigma principle](how-it-works.md).
- **The contract enforces your limits.** It pays only addresses you approve, up to your caps. The agent cannot change them.
- **The agent never needs a key.** It calls the SDK or a set of tools. A separate program, the signer, holds the payment keys.

> **Testnet only.** Kleidi is not audited and refuses to run on mainnet.

## Try it now

```bash
npx kleidi init
npx kleidi ui
```

The first command makes a wallet with test money. The second opens a [dashboard](dashboard.md) where you can make a payment and copy the code for it. The [quickstart](quickstart.md) explains each step.

> **Not on npm yet?** From a clone of the repository, run `npm install` once, then use `npm run cli -- <command>` wherever the docs say `npx kleidi <command>`.

## Find your guide

| You want to | Read |
| --- | --- |
| Make a first payment | [Quickstart](quickstart.md) |
| Give a wallet to Claude, an OpenAI agent, LangChain, or the Vercel AI SDK | [Connect an agent](agents.md) |
| Buy from paid APIs | [Pay x402 sellers](x402.md) |
| Get paid for your own API | [Charge for an API](sellers.md) |
| Test without keys or internet | [Test without a network](local-mode.md) |
| Decide how much an agent may spend | [Limits](limits.md) |
| Prepare for a leaked key | [Freeze and recover](recovery.md) |
| Look up a method, error, or command | [SDK](sdk.md), [errors](errors.md), [CLI](cli.md) |

## The parts

| Part | What it does | Holds keys? |
| --- | --- | --- |
| Vault | A contract on Stellar. Holds the money and checks every payment | No |
| Signer | A small program on your computer. Signs each payment with a new key | Payment keys |
| `@kleidi/sdk` | What your code calls | A fee account and a password for the signer |
| `@kleidi/mcp` | The same wallet as tools for an agent | Same as the SDK |
| `kleidi` | The command line, for setup and owner actions | Owner and guardian keys, until you move them |
| `@kleidi/seller` | Puts a price on your own API | No |

## Words used in these docs

| Word | Meaning |
| --- | --- |
| Stroop | The smallest unit. 10,000,000 stroops is 1 XLM. USDC uses the same scale |
| Recipient | An address the vault may pay |
| Lane | A queue of payments with its own keys. More lanes let payments run at the same time |
| Step | How many keys a lane has used |
| `requestId` | Your own name for a payment. The same one is never paid twice |
| Owner | Whoever holds the owner key. Sets limits and can freeze the vault |
| Guardians | Three keys. Any two can replace every payment key |
| Fee account | An ordinary Stellar account that pays network fees |
