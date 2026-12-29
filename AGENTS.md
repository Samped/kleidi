# Instructions for agents and reviewers

Kleidi is a wallet for AI agents on Stellar testnet. A vault contract holds the money, accepts each payment key once, and enforces the owner's limits. Start with [README.md](README.md), then [ARCHITECTURE.md](ARCHITECTURE.md).

## Run it

Needs Node.js 22 or newer and internet access. No environment variables, API keys, or real money.

```bash
npm install
npm run cli -- init                    # deploys a testnet vault and starts the signer on port 8787
npm run cli -- recipients              # prints the address it may pay
npm run cli -- pay <address> 0.1       # prints the transaction hash
npm run steal                          # reuses the key that just paid. Expect BAD_KEY and exit code 0
npm run cli -- stop
```

- If port 8787 is in use, add `--port 8971` to `init`.
- `npm run cli -- ui --demo --no-open` shows the dashboard with pretend data and needs no wallet.
- `npm run cli -- --help` lists every command. [docs/cli.md](docs/cli.md) explains them.
- If `init` stops halfway because testnet is busy, run it again. It carries on.

## Test it

```bash
npm run test:quick        # type checks and JavaScript tests, about 30 seconds, no Rust
npm run test:contracts    # contract tests. Needs Rust 1.92 and the wasm32v1-none target
```

`npm test` also runs the experimental passport and pool tests, which need proof files that are not in git.

## Where things are

| Path | What it holds |
| --- | --- |
| `contracts/vault` | The vault contract. `__check_auth` in `src/lib.rs` checks every payment |
| `packages/signer` | Makes the one-time keys and signs |
| `packages/sdk`, `packages/cli`, `packages/mcp`, `packages/seller` | What developers install |
| `site` | The homepage and the online dashboard |
| `examples` | A paid API, small agents, and the used-key check |
| `contracts/pool`, `contracts/passport`, `circuits` | Experimental extras |

## Rules for changes

- Never print, commit, or copy anything from `.secrets`.
- A used payment key must never be accepted again, on any lane or after a recovery.
- Rust and TypeScript must encode messages the same way. See [ENCODING.md](ENCODING.md).
- Kleidi refuses mainnet. Do not remove that check.
- After changing a package, run `npm run build` before using the built command line.
