# Charge for an API

`@kleidi/seller` puts a price on a route. The server needs only the address to be paid. It holds no keys.

```bash
npm install @kleidi/seller express
```

```js
import express from "express";
import { requirePayment, xlm } from "@kleidi/seller";

const app = express();

app.get("/data", requirePayment({ price: xlm("0.1"), recipient: "G..." }), (req, res) => {
  res.json({ data: "paid content", transaction: req.payment.txHash });
});

app.listen(3000);
```

Buyers call it with `wallet.fetch(url, { maxPrice })`, or from a terminal:

```bash
npx kleidi fetch http://localhost:3000/data 1000000
```

The buyer's vault must allow your address first. Its owner adds you with `kleidi set-policy`.

## Next.js, Hono, Bun, and Deno

Use `withPayment` where a handler takes a `Request` and returns a `Response`:

```js
import { withPayment, xlm } from "@kleidi/seller";

export const GET = withPayment({ price: xlm("0.1"), recipient: "G..." }, (request, payment) =>
  Response.json({ data: "paid content", transaction: payment.txHash }),
);
```

## How a payment is checked

1. A request without payment gets status 402 and a signed challenge with the price, address, token, and network.
2. The buyer pays on Stellar, then signs the challenge with the account that sent the transaction.
3. The server looks the transaction up on Stellar. It must have succeeded, be newer than the challenge, and pay the full price in the right token to your address.
4. Each transaction works once. A second use gets status 409.

Seeing someone's transaction on the public ledger is not enough to use it, because only the payer can sign the claim.

A challenge covers one method and URL, including the query string. It does not cover the request body, so do not set a price from the body.

## More than one server, or restarts

By default, open challenges and used payments are kept in memory. A restart cancels open challenges, and a buyer who had just paid would not be served. With several servers, a buyer could reach one that did not issue the challenge.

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

`tx_hash` must be the table's primary key. You can delete rows older than `ttlSeconds` plus a minute.

A payment is marked used just before your handler runs. If the handler then fails, the buyer has paid and cannot reuse that payment, so log `payment.txHash` and decide how you handle refunds.

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `price` | required | In stroops. `xlm("0.1")` converts from XLM |
| `recipient` | required | The address that gets paid |
| `token` | XLM | Token contract address |
| `network` | `"testnet"` | `"testnet"`, `"futurenet"`, `"standalone"`, or a `LocalNetwork` for tests |
| `rpcUrl` | the network's public server | Your own Stellar RPC server |
| `ttlSeconds` | `600` | How long a buyer has to pay |
| `secret`, `store` | in memory | Set both for several servers or restarts |
