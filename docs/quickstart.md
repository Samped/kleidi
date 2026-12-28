# Quickstart

Give an agent its own wallet on Stellar testnet in about five minutes. You need Node.js 22 or newer. You do not need Rust or the Stellar CLI.

## 1. Create the wallet

```bash
mkdir my-agent && cd my-agent
npm init -y && npm pkg set type=module
npm pkg set overrides.axios=1.23.0
npm install kleidi @kleidi/sdk
npx kleidi init
```

The `overrides` line replaces an old version of `axios` that the Stellar SDK asks for and `npm audit` warns about. Run it before you install. Already installed? See [how to fix it](errors.md#npm-audit-warns-about-axios).

`init` creates the keys, deploys a vault, adds test XLM, and starts the signer. If it stops halfway, run it again in the same folder and it carries on.

It ends by printing the vault address and who the wallet may pay. By default that is a new test account. To choose your own:

```bash
npx kleidi init --recipient G... --max-payment 1 --daily-limit 10
```

Prefer to click? Run `npx kleidi ui` instead of `init` and choose **Create my wallet** in the [dashboard](dashboard.md).

Keys are saved in `.secrets`. Add that folder to `.gitignore` before you commit anything.

## 2. Make a payment

Save this as `pay.js`:

```js
import { Kleidi, xlm } from "@kleidi/sdk";

const wallet = await Kleidi.load();
const payment = await wallet.pay({
  to: process.argv[2],
  amount: xlm("0.1"),
  requestId: "order-1001",
});
console.log("paid", payment.hash);
```

```bash
node pay.js <an address the wallet may pay>
```

To see the payment, run `npx kleidi ui`. It opens the [dashboard](dashboard.md) in your browser. The dashboard can also make payments and write the code for you.

`requestId` is your own name for the payment. Reuse it when you retry, and the payment cannot happen twice. If you leave it out, every call is a new payment.

## 3. Handle errors

Every expected error has a `code` and a `hint` that says what to do.

```js
try {
  await wallet.pay({ to, amount: xlm("0.1"), requestId: "order-1001" });
} catch (err) {
  console.error(err.code, err.message, err.hint);
}
```

| Code | Meaning |
| --- | --- |
| `NOT_SET_UP` | No wallet in this folder |
| `SIGNER_OFFLINE` | The signer is not running. Use `npx kleidi start` |
| `RPC_UNAVAILABLE` | The Stellar server is busy or unreachable, after several tries |
| `RECIPIENT_NOT_ALLOWED` | The address is not on the vault's list |
| `LIMIT_EXCEEDED` | Too large for one payment, or for a lane's budget today |
| `DAILY_LIMIT_EXCEEDED` | The vault's daily limit is used up |
| `INSUFFICIENT_BALANCE` | The vault needs more funds |
| `FROZEN` | The owner froze the vault |
| `ALREADY_PAID` | This `requestId` was already paid. Read it with `wallet.receipt(requestId)` |
| `PENDING` | The payment was sent but its result is not known yet |
| `PRICE_TOO_HIGH` | A seller asked for more than `maxPrice`. Nothing was paid |
| `NOT_DELIVERED` | You paid, but the seller is down. Call `fetch` again with the same `requestId` to collect it without paying again |
| `PAYMENT_NOT_ACCEPTED` | A seller asked for something this wallet cannot pay, or refused a payment. The message says which |

After `PENDING`, keep the same `requestId`. Run `npx kleidi recover-pending`, or call `wallet.recoverPending()`, then retry. A new `requestId` could pay a second time.

## 4. Pay for an API

```js
const response = await wallet.fetch("https://api.example.com/data", { maxPrice: xlm("0.1") });
console.log(await response.json());
```

If the API asks for payment, the wallet pays once and repeats the request. It never pays more than `maxPrice`, and never pays an address the vault does not allow.

If the seller goes down after you pay, `fetch` keeps trying for about 40 seconds. After that it throws `NOT_DELIVERED`. Call it again with the same `requestId`, also in `err.requestId`, within 24 hours. This works even if your program crashed, as long as you passed your own `requestId`. It applies to sellers that use `@kleidi/seller`.

## Next

- [Connect an agent framework](agents.md)
- [Pay x402 sellers](x402.md)
- [Charge for your own API](sellers.md)
- [Test without a network](local-mode.md)
- [Change limits, network, and other settings](configuration.md)
