# Charge for an API

`@kleidi/seller` puts a price on a route. Kleidi wallets and other [x402](https://docs.x402.org) wallets on Stellar can pay it. The server needs only the address to be paid. It holds no keys.

```bash
npm init -y && npm pkg set overrides.axios=1.23.0
npm install @kleidi/seller express
```

```js
import express from "express";
import { requirePayment, usdc } from "@kleidi/seller";

const app = express();

app.get("/data", requirePayment({ price: usdc("0.1"), token: "usdc", recipient: "G..." }), (req, res) => {
  res.json({ data: "paid content", transaction: req.payment.txHash });
});

app.listen(3000);
```

Buyers call it with `wallet.fetch(url, { maxPrice })`, or from a terminal:

```bash
npx kleidi fetch http://localhost:3000/data 1000000
```

A Kleidi buyer's vault must allow your address first. Its owner adds you with `kleidi allow <address>`.

## USDC or XLM

**Use USDC if you want x402 buyers.** The official x402 wallet refuses other tokens unless its owner changes a setting. A `G...` recipient must first add a USDC trustline, or payments to it fail.

For XLM, leave out `token` and write `price: xlm("0.1")`. A Kleidi vault pays with the one token it was created with, so an XLM vault cannot pay a USDC price.

## Next.js, Hono, Bun, and Deno

Use `withPayment` where a handler takes a `Request` and returns a `Response`:

```js
import { withPayment, usdc } from "@kleidi/seller";

export const GET = withPayment({ price: usdc("0.1"), token: "usdc", recipient: "G..." }, (request, payment) =>
  Response.json({ data: "paid content", transaction: payment.txHash }),
);
```

## x402 buyers

x402 is on by default on testnet. Each 402 response carries both offers, and the buyer uses the one it knows. Kleidi wallets use ours, because it needs no third party.

An x402 buyer only signs the payment. A **facilitator** then sends it to Stellar and pays the network fee. The default is the public test service at `https://www.x402.org/facilitator`, which receives the signed payment and your price and address. It can be slow or busy, so choose another one for anything serious:

```js
requirePayment({
  price: usdc("0.1"),
  token: "usdc",
  recipient: "G...",
  x402: {
    facilitatorUrl: "https://facilitator.example.com",
    headers: { authorization: `Bearer ${process.env.FACILITATOR_KEY}` },
  },
});
```

Use `x402: false` to accept Kleidi wallets only.

The server does not take the facilitator's word. Before your handler runs, it finds the payment on Stellar and checks that it is the one this buyer signed, for the right price, and made after the request arrived. If the facilitator times out, the server looks on Stellar for up to 15 seconds before refusing. A payment that lands later than that has been taken without delivery, so watch your server log for facilitator errors.

## How a Kleidi payment is checked

1. A request without payment gets status 402 and a signed challenge with the price, address, token, and network.
2. The buyer pays on Stellar, then signs the challenge with the account that sent the transaction.
3. The server looks the transaction up on Stellar. It must have succeeded, be newer than the challenge, and pay the full price in the right token to your address.
4. Each transaction works once. A second use gets status 409.

Seeing someone's transaction on the public ledger is not enough to use it, because only the payer can sign the claim.

A challenge covers one method and URL, including the query string. It does not cover the request body, so do not set a price from the body.

## More than one server, or restarts

By default, open challenges and used payments are kept in memory. A restart cancels open challenges, and a buyer who had paid but not yet collected cannot be served. With several servers, a buyer could reach one that did not issue the challenge.

To fix both, set `secret` and `store` together:

```js
requirePayment({
  price: xlm("0.1"),
  recipient: "G...",
  secret: process.env.PAYWALL_SECRET, // a long random value, the same on every server
  store: {
    // Return true only the first time. The database must decide, not this code.
    claim: async (txHash) => {
      const result = await db.query(
        "INSERT INTO used_payments (tx_hash) VALUES ($1) ON CONFLICT DO NOTHING",
        [txHash],
      );
      return result.rowCount === 1;
    },
  },
});
```

`tx_hash` must be the table's primary key. Keep each row for at least two days. A buyer who paid in time can collect for 24 hours after the offer ends, for example after your server was down.

If the server cannot check a payment, it fails without using the payment up. Kleidi wallets then try again for about 40 seconds, and can collect later with the same `requestId`.

A payment is marked used just before your handler runs. If the handler then fails, or the connection drops while it answers, the buyer has paid and cannot reuse that payment, so log `payment.txHash` and decide how you handle refunds.

## Other frameworks

Call `createPaywall(options).check({ resource, header })` yourself. Always send the `headers` from its result, because x402 wallets read them.

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `price` | required | In the token's smallest unit. `usdc("0.1")` and `xlm("0.1")` convert |
| `recipient` | required | The address that gets paid |
| `token` | XLM | `"usdc"` or a token contract address |
| `network` | `"testnet"` | `"testnet"`, `"futurenet"`, `"standalone"`, or a `LocalNetwork` for tests |
| `rpcUrl` | the network's public server | Your own Stellar RPC server |
| `ttlSeconds` | `600` | How long a buyer has to pay |
| `x402` | on for testnet | `false`, or `{ facilitatorUrl, headers }`. Other networks need a `facilitatorUrl` |
| `secret`, `store` | in memory | Set both for several servers or restarts |
