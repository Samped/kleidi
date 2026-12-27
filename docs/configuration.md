# Configuration

Amounts are in stroops, except `init` options. 10,000,000 stroops is 1 XLM. In code, `xlm("0.1")` converts for you.

## Choices made at setup

`npx kleidi init` accepts:

| Option | Default | Change it later? |
| --- | --- | --- |
| `--recipient <address>` (repeatable) | a new test account | Yes, with `set-policy` |
| `--max-payment <xlm>` | 5 | Yes, with `set-policy` |
| `--daily-limit <xlm>` | 20 | Yes, with `set-policy` |
| `--lanes <1-8>` | 1 | Add more with `add-lane` |
| `--port <port>` | 8787 | Yes, edit `signerUrl` in `.secrets/wallet.json` |
| `--rpc-url <url>` | the network's public server | Yes, see below |
| `--network <name>` | `testnet` | No. Also accepts `futurenet` and `standalone` |
| `--token <usdc or contract>` | XLM | No. Needs `--recipient` too |
| `--recovery-delay <seconds>` | 15 | No |
| `--no-start` | | Run `npx kleidi start` when you need the signer |

The default recovery delay suits testing only. The delay is the owner's time to cancel a recovery they did not ask for, so choose hours or days for anything longer lived.

With a token other than XLM, the seller, the vault, and the wallet must all use the same token contract, and you fund the vault yourself.

## Limits and recipients

```bash
npx kleidi set-policy <maxPayment> <dailyLimit> <recipient...>
```

This replaces the whole recipient list, so include every address you want to keep. The daily limit covers the last 24 hours.

## Lanes

A lane makes one payment at a time, about 10 seconds each. More lanes let payments run side by side:

```bash
npx kleidi add-lane 1
```

The SDK picks a free lane for you. Each new lane gets its own fee account, funded with test XLM. Each lane also has its own budget per UTC day: the daily limit for lanes made by `init`, and 20 XLM for `add-lane`. The vault's daily limit still covers all lanes together.

## Use your own RPC server

The public testnet server is often busy. Kleidi waits and retries, then reports `RPC_UNAVAILABLE`. For steady use, run your own or use a provider. Kleidi uses the first of these that is set:

1. `rpcUrl` in code, or `rpcUrl` in `.secrets/wallet.json` (`--rpc-url` saves it there)
2. The `KLEIDI_RPC_URL` environment variable
3. The network's public server

## Override settings in code

```js
const wallet = await Kleidi.load({ rpcUrl: "https://my-rpc.example.com" });
```

If keys come from a secret manager instead of `.secrets`, use `Kleidi.create({ vaultAddress, token, signerUrl, signerToken, feePayerSecret })`.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `KLEIDI_HOME` | Folder that holds `.secrets`. Defaults to the current folder |
| `KLEIDI_DATA_DIR` | Path to use instead of `.secrets` itself |
| `KLEIDI_RPC_URL` | Stellar RPC server |
| `KLEIDI_SIGNER_PORT` | Port the signer listens on. Clients follow `signerUrl` in `wallet.json`, so change both |
| `KLEIDI_SIGNER_HOST` | Loopback address the signer listens on. Default `127.0.0.1`; public addresses are refused |
| `KLEIDI_LOCAL` | Makes the MCP server use a [pretend wallet](local-mode.md) that may pay these names |
| `KLEIDI_FETCH_ORIGINS` | Sites the MCP server may buy from, separated by commas. Adds the `wallet_fetch` tool |
| `KLEIDI_POOL_AMOUNT` | Deposit size for `npm run deploy:pool`, in stroops. Default 1000000 |
| `KLEIDI_CIRCUITS_DIR` | Folder with the compiled pool and passport circuits |

## Private pool and passport

These are not part of `init`. They need this repository, Rust, and the Stellar CLI, and run on testnet only. See the [README](../README.md).
