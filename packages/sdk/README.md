<p align="center"><a href="https://github.com/Samped/kleidi"><img src="https://raw.githubusercontent.com/Samped/kleidi/main/site/logo-light.svg" alt="Kleidi" width="260"></a></p>

# @kleidi/sdk

**Let your code or AI agent pay on Stellar, within limits it cannot change.**

Kleidi keeps the money in a smart contract. Each payment is signed with a one-time post-quantum key, which the contract then retires. It pays only addresses you approve, up to your caps.

## Install

You need Node.js 22 or newer. In your project folder, run:

```bash
npm pkg set type=module overrides.axios=1.23.0
npm install kleidi @kleidi/sdk
npx kleidi init
```

`init` creates a wallet with test money. The `overrides` setting replaces an old version of `axios` that the Stellar SDK asks for.

## Pay

```js
import { Kleidi, xlm } from "@kleidi/sdk";

const wallet = await Kleidi.load();
const payment = await wallet.pay({ to: "G...", amount: xlm("0.1"), requestId: "order-1001" });
console.log(payment.hash);
```

Reuse the same `requestId` when you retry. It is never paid twice.

## Buy from a paid API

```js
const response = await wallet.fetch("https://api.example.com/data", { maxPrice: xlm("0.1") });
```

If the API asks for payment, the wallet pays once and repeats the request. It works with x402 sellers and [`@kleidi/seller`](https://www.npmjs.com/package/@kleidi/seller).

## Test without a network

```js
import { LocalKleidi, xlm } from "@kleidi/sdk";

const wallet = new LocalKleidi({ recipients: ["shop"] });
await wallet.pay({ to: "shop", amount: xlm("0.5") });
```

## Handle errors

Every expected error has a `code`, a `message`, and often a `hint`:

```js
try {
  await wallet.pay({ to: "G...", amount: xlm("0.1"), requestId: "order-1001" });
} catch (err) {
  console.error(err.code, err.hint); // for example RECIPIENT_NOT_ALLOWED
}
```

[SDK reference](https://github.com/Samped/kleidi/blob/main/docs/sdk.md) · [Errors](https://github.com/Samped/kleidi/blob/main/docs/errors.md) · [Limits](https://github.com/Samped/kleidi/blob/main/docs/limits.md) · [Source code](https://github.com/Samped/kleidi)

## Status

Version 0.1 is a testnet preview. It has not been independently audited and refuses to run on mainnet, so use it with test money only. See [Security](https://github.com/Samped/kleidi/blob/main/SECURITY.md).

## License

MIT
