# Kleidi

A quantum-resistant wallet for AI agents on Stellar that changes its key after every payment. **Testnet only.** This code is not audited.

Each payment is signed with a one-time ML-DSA-65 (post-quantum) key. The contract then retires that key, so a stolen used key is worthless. We call this the **Enigma principle**, after the machine whose rotors moved with every letter typed. The vault also pays only the addresses you approve, up to your limits. A tricked agent cannot get around that, as long as it cannot reach the owner keys.

```js
import { Kleidi, xlm } from "@kleidi/sdk";

const wallet = await Kleidi.load();
await wallet.pay({ to: "G...", amount: xlm("0.1"), requestId: "order-1001" });
```

## Start here

| Guide | For |
| --- | --- |
| [Quickstart](docs/quickstart.md) | Create a wallet and make a payment in five minutes |
| [Dashboard](docs/dashboard.md) | See the wallet, try payments, and copy working code |
| [Connect an agent](docs/agents.md) | Claude Agent SDK, OpenAI Agents SDK, LangChain, Vercel AI SDK, and MCP clients |
| [Pay x402 sellers](docs/x402.md) | Buy from any approved x402 seller on Stellar testnet |
| [Charge for an API](docs/sellers.md) | Add a price to a route, for Kleidi and x402 wallets |
| [Test without a network](docs/local-mode.md) | Unit tests and offline development |
| [Configuration](docs/configuration.md) | Limits, lanes, network, RPC server, and environment variables |

## Work on this repository

You need Node.js 22+. To change the contracts, you also need Rust 1.91+ with `wasm32v1-none`, and Stellar CLI 30+.

```bash
npm install
npm run cli -- init
npm run ui
```

`npm run ui` opens the [dashboard](docs/dashboard.md). `npm run cli --` runs the same commands as `npx kleidi`, from source. In this repository, `npm run signer` runs the signer in the terminal. After changing the vault contract, run `npm run build:vault` to update the copy that `init` deploys.

`npm run deploy:vault` and `npm run redeploy:vault` build and deploy the vault from source with the Stellar CLI. They use fixed test limits.

## Owner actions

```bash
npm run cli -- freeze
npm run cli -- unfreeze
npm run cli -- recover
npm run cli -- cancel-recovery
npm run cli -- add-lane 1
npm run cli -- set-policy <maxPayment> <dailyLimit> <recipient...>
```

`set-policy` replaces the whole recipient list. Include the pool address if you want to keep making pool deposits.

`recover` replaces every lane key, using two of the three guardians. If the recovery delay is over a minute, run it once to start and again after the delay to finish.

The same `requestId` never pays twice. If a payment is sent but not confirmed in time, it stays `submitted` and its lane waits until it lands or expires. Run `npm run cli -- recover-pending` to settle it.

## Examples

```bash
npm run paid-api         # a paid API; needs no keys
npm run cli -- fetch http://127.0.0.1:8790/data 1000000
npm run agent            # a scripted agent using the SDK
npm run agent:mcp        # the same through MCP
```

The [framework examples](examples/frameworks) run from a project that has the packages installed.

## Demo

```bash
npm run signer
npm run demo
```

Open http://127.0.0.1:8788 and follow the buttons.

## Private pool

The pool holds notes of one fixed size: 1,000,000 stroops, or the value of `KLEIDI_POOL_AMOUNT` when you deploy it. The vault authorizes `pool.deposit` together with the matching token transfer. A deposit inserts a Poseidon commitment. A withdraw needs a Groth16 proof that the note is in the tree. The nullifier is bound to the note, so a spent note cannot be withdrawn again to another recipient. Notes are stored encrypted locally, and are saved before the deposit is sent. After a note is in the pool, vault payment rules do not apply to the withdraw. A few deposits give weak privacy. The proof system is not quantum-resistant.

```bash
npm run setup:pool
npm run deploy:pool
npm run test:pool
npm run test:pool-live
npm run sync:pool
```

`setup:pool` makes new withdraw keys, which only work with a pool deployed afterwards. Notes in an older pool need the old keys, which are saved in `circuits/build/backup-withdraw-*`. `sync:pool` copies the on-chain leaves and keeps your notes.

## Agent passport

The passport is a real Groth16 proof. An issuer puts a Poseidon commitment on an approved list. The agent proves membership and non-expiry without revealing which commitment it is. The expiry time is public, so a passport with an unusual expiry can still stand out. The proof is bound to the provider and the request id. The passport API verifies the proof on a Soroban contract, which consumes the nullifier, then requires a Kleidi payment whose Stellar transaction is checked on testnet. Payment still needs the vault ML-DSA signature. The passport does not hide the vault address, amount, or recipient. Common ZK on Stellar is not quantum-resistant. The local setup is a demo ceremony, not a production powers-of-tau event.

```bash
npm run setup:passport
npm run test:passport
npm run deploy:passport
npm run signer
npm run passport-api
npm run demo
```

Then use demo buttons 7 and 8. Run `deploy:passport` again after every `setup:passport`, because the keys must match the contract.

## Website

`npm run site` shows the homepage from [site](site) at http://127.0.0.1:4750. `npm run build:site` puts a copy for any static host in `site/dist`.

## Tests

```bash
npm test                 # everything that runs offline
npm run test:encoding
npm run test:signer
npm run test:sdk
npm run test:seller
npm run test:docs
npm run test:ui
npm run test:contracts
npm run test:mcp
npm run test:crash
npm run test:lanes
npm run test:passport
npm run typecheck
```

See [ARCHITECTURE.md](ARCHITECTURE.md) and [SECURITY.md](SECURITY.md).

## Encoding

See [ENCODING.md](ENCODING.md). Rust and TypeScript must keep matching vectors.

## Limits of this design

- Testnet only
- Fee payer and source account still use Ed25519
- A stolen master seed can derive every future lane key
- x402 payments depend on a facilitator. The default is a public test service
- A vault holds one token, so an XLM vault cannot pay a USDC seller
- Independent review is required before real money
- Passport proofs use BN254 Groth16 and are not quantum-resistant
- The local passport setup is not a production trusted ceremony
