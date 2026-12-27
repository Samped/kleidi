<p align="center"><a href="https://github.com/Samped/kleidi"><img src="https://raw.githubusercontent.com/Samped/kleidi/main/site/logo-light.svg" alt="Kleidi" width="260"></a></p>

# @kleidi/seller

**Charge for an API route, and get paid on Stellar.**

Kleidi wallets and other x402 wallets on Stellar can pay. Your server needs only the address to be paid, and holds no keys. It checks every payment on Stellar before it delivers.

## Install

You need Node.js 22 or newer. In your project folder, run:

```bash
npm pkg set overrides.axios=1.23.0
npm install @kleidi/seller express
```

## Use it

```js
import express from "express";
import { requirePayment, usdc } from "@kleidi/seller";

const app = express();
app.get(
  "/data",
  requirePayment({ price: usdc("0.1"), token: "usdc", recipient: "G..." }),
  (req, res) => res.json({ answer: 42 }),
);
app.listen(3000);
```

For XLM, leave out `token` and write `price: xlm("0.1")`. For Next.js, Hono, Bun, and Deno, use `withPayment`.

## Good to know

- x402 payments go through a facilitator, by default the public test service at x402.org. Set your own with `x402: { facilitatorUrl }`, or turn x402 off with `x402: false`.
- Used payments are kept in memory. If you run several servers, or need them to survive a restart, set `secret` and `store` together.
- A Kleidi buyer must approve your address before it can pay you.

[Seller guide](https://github.com/Samped/kleidi/blob/main/docs/sellers.md) · [Source code](https://github.com/Samped/kleidi)

## Status

Version 0.1 is a testnet preview. It has not been independently audited and refuses to run on mainnet, so use it with test money only. See [Security](https://github.com/Samped/kleidi/blob/main/SECURITY.md).

## License

MIT
