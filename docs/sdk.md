# SDK reference

```bash
npm init -y && npm pkg set overrides.axios=1.23.0
npm install @kleidi/sdk
```

```js
import { Kleidi, LocalKleidi, LocalNetwork, KleidiError, xlm, usdc } from "@kleidi/sdk";
```

Node.js 22 or newer. Use it on a server or in a script, not in a browser, because it reads keys from disk.

## Amounts

Every amount is a `bigint` in stroops. These convert from text:

```js
xlm("0.1");  // 1000000n
usdc("2.5"); // 25000000n
```

They accept up to 7 decimals and throw on anything else. Pass text, not numbers, so nothing is rounded.

## Open a wallet

### Kleidi.load(options?)

Opens the wallet that `npx kleidi init` made. It looks for `.secrets` in `KLEIDI_HOME`, or else in the current folder. Options override saved settings.

```js
const wallet = await Kleidi.load();
const faster = await Kleidi.load({ rpcUrl: "https://my-rpc.example.com" });
```

Throws `NOT_SET_UP` if there is no wallet.

### Kleidi.create(config)

For keys that come from a secret manager instead of files.

| Field | Required | Meaning |
| --- | --- | --- |
| `vaultAddress` | Yes | The vault contract |
| `token` | Yes | The token contract the vault holds |
| `signerUrl`, `signerToken` | Yes | Where the signer listens, and its password |
| `feePayerSecret` | Yes | Secret key of the fee account |
| `laneFeePayerSecrets` | | Fee accounts of other lanes, for example `{ 1: "S..." }` |
| `recipients` | | Lets `check` and `pay` refuse other addresses without asking the network |
| `network`, `rpcUrl` | | Default to `testnet` and its public server |

## Pay

### wallet.pay(options)

```js
const payment = await wallet.pay({
  to: "G...",
  amount: usdc("0.1"),
  requestId: "order-1001",
});
```

| Option | Required | Meaning |
| --- | --- | --- |
| `to` | Yes | An approved address |
| `amount` | Yes | In stroops |
| `requestId` | | Your own name for the payment, up to 128 characters. Reuse it to retry safely. Without it, every call is a new payment |
| `laneId` | | Use this lane. By default the least busy one is picked |

Returns when the payment is confirmed:

| Field | Meaning |
| --- | --- |
| `hash` | The Stellar transaction |
| `requestId` | Yours, or the one that was made for you |
| `laneId`, `stepBefore` | Which lane and key signed it |
| `payer` | The fee account that sent it |

### wallet.fetch(url, options)

Works like `fetch`. If the site answers 402, it pays and repeats the request.

```js
const response = await wallet.fetch("https://api.example.com/data", {
  maxPrice: usdc("0.1"),
  requestId: "report-42",
});
```

| Option | Required | Meaning |
| --- | --- | --- |
| `maxPrice` | Yes | The most to pay, in stroops |
| `requestId` | | Reuse it to retry, or to collect a purchase that was paid but not delivered |
| `recipient` | | Refuse to pay anyone else, even if the vault would |
| `init` | | Passed on to `fetch`: method, headers, body. Use text or bytes for the body, not a stream |

Returns the site's `Response`. If the site is free, nothing is paid. Works with [x402 sellers](x402.md) and [@kleidi/seller](sellers.md).

### wallet.check(options)

Tests a payment without making it. Returns `{ ok: true, status }`, or throws the error the payment would give. See [what it covers](limits.md#check-before-you-pay).

## Read

### wallet.status()

```js
const { balance, frozen, max_payment, daily_limit } = await wallet.status();
```

| Field | Type | Meaning |
| --- | --- | --- |
| `balance` | string | What the vault holds, in stroops |
| `frozen` | boolean | Whether payments are stopped |
| `max_payment`, `daily_limit` | bigint | Your caps |
| `token` | string | The token contract |
| `lane0_step`, `lane0_key_hash` | bigint, string | The first lane's step and current key |
| `owner_nonce`, `recovery_nonce` | bigint | Counters that stop old owner messages from being reused |

### wallet.lanes()

One item per lane: `laneId`, `step`, `keyHash`, `budget`, and `spentToday`.

### wallet.spentLastDay()

What counts against the daily cap right now, as a `bigint`.

### wallet.receipt(requestId)

The signer's record of a payment, or `null`.

| Field | Meaning |
| --- | --- |
| `status` | `pending`, `submitted`, `confirmed`, or `failed` |
| `to`, `amount` | Who and how much. The amount is text, in stroops |
| `txHash` | The transaction, once there is one |
| `chainVerified` | `true` if Stellar confirms it just now. The network keeps recent transactions only, so an old payment can show `false` |
| `createdAt`, `confirmedAt` | Times in milliseconds |

A receipt proves payment, not delivery.

### wallet.recoverPending()

Settles payments whose result was unknown, without paying twice. Returns `{ recovered, results }`. Each result has a `requestId`, and `hash` if it was paid. `stillInFlight: true` means wait and try again.

## Test

### new LocalKleidi(options)

A pretend wallet with `status`, `check`, `pay`, `receipt`, and `fetch`. See [Test without a network](local-mode.md).

| Option | Default |
| --- | --- |
| `recipients` | Required. Any text works, such as `"shop"` |
| `balance` | 1000 |
| `maxPayment` | 5 |
| `dailyLimit` | 20 |
| `network` | A new `LocalNetwork`. Share one with a local seller |

`setFrozen(true)` freezes it.

## Errors

Every expected failure is a `KleidiError` with a `code`, a `message`, often a `hint`, and a `requestId` when a purchase had started. See [Errors](errors.md).

```js
try {
  await wallet.pay({ to, amount: usdc("0.1"), requestId: "order-1001" });
} catch (err) {
  if (err.code === "RECIPIENT_NOT_ALLOWED") askOwner(to);
  else throw err;
}
```
