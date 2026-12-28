# Errors

Every expected failure has a `code` your program can test, a `message`, and often a `hint` with the next step. The command line, the SDK, and the agent tools use the same codes.

```js
try {
  await wallet.pay({ to, amount, requestId });
} catch (err) {
  console.error(err.code, err.message, err.hint, err.requestId);
}
```

## Was I charged?

| Codes | Paid? |
| --- | --- |
| `PENDING` | Not known yet |
| `ALREADY_PAID`, `NOT_DELIVERED` | Yes, once |
| `PAYMENT_NOT_ACCEPTED` | Yes if the message starts with "paid in". Otherwise not seen on Stellar |
| `RPC_UNAVAILABLE`, `SIGNER_OFFLINE`, `UNKNOWN` | Usually not, but the connection may have dropped after sending. Check with `wallet.receipt(requestId)` |
| All others | No |

**To retry safely, always reuse the same `requestId`.**

## A rule stopped it

| Code | Why | What to do |
| --- | --- | --- |
| `RECIPIENT_NOT_ALLOWED` | The address is not on the vault's list | The owner adds it with `kleidi allow <address>` |
| `LIMIT_EXCEEDED` | Over the payment cap, or over a lane's budget today | Pay less, or raise the cap. For a lane budget, wait until midnight UTC or add a lane |
| `DAILY_LIMIT_EXCEEDED` | Over the 24-hour cap | Wait for earlier payments to drop out, or raise the cap |
| `FROZEN` | The owner or a recovery froze the vault | See [Freeze and recover](recovery.md) |
| `INSUFFICIENT_BALANCE` | The vault does not hold enough | Send more to the vault address |

Do not retry these in a loop. The answer will not change by itself.

## The result is unknown, or it was already paid

| Code | Why | What to do |
| --- | --- | --- |
| `PENDING` | It was sent and not confirmed yet, or an earlier payment holds the lane | Run `kleidi recover-pending`, then retry with the same `requestId` |
| `ALREADY_PAID` | This `requestId` was paid before | Treat it as success. Read it with `wallet.receipt(requestId)` |

> **Never retry `PENDING` with a new `requestId`.** That could pay twice.

## Buying from a site

| Code | Why | What to do |
| --- | --- | --- |
| `PRICE_TOO_HIGH` | The price is above your `maxPrice` | Raise `maxPrice` if the price is fair |
| `NOT_DELIVERED` | You paid, but the seller is down | Call `fetch` again with the same `requestId`, within 24 hours. It collects without paying again |
| `PAYMENT_NOT_ACCEPTED` | The seller wants something this wallet cannot pay, or refused the payment | Read the message. If it has a transaction, show it to the seller |

## Setup problems

| Code | Why | What to do |
| --- | --- | --- |
| `NOT_SET_UP` | No wallet in this folder | Run `npx kleidi init`, or set `KLEIDI_HOME` |
| `SIGNER_OFFLINE` | The signer is not running | Run `npx kleidi start` |
| `RPC_UNAVAILABLE` | The Stellar server is busy or unreachable | Try again in a minute, or [use your own server](configuration.md#use-your-own-rpc-server) |
| `BAD_KEY` | The signer's keys do not match the vault | Check that both use the same `.secrets` folder |
| `BAD_LANE` | That lane does not exist | Leave out `laneId`, or run `kleidi add-lane` |
| `UNKNOWN` | Anything else | The message has the details |

## npm audit warns about axios

The Stellar SDK asks for `axios` 1.20.0, which has known security problems. npm lists the warning once for every package that depends on it, so one problem can show as eight. The fix is to use a newer `axios`. In your project folder, run:

```bash
npm pkg set overrides.axios=1.23.0
npm install
```

`npm audit` should then stop naming `axios`. Do this in your own project, because npm ignores this setting when it comes from a package you install.

## From the contract

If you call the vault yourself, you see its numbers instead:

| Number | Name | SDK code |
| --- | --- | --- |
| 1 | `Frozen` | `FROZEN` |
| 2 | `BadKey` | `BAD_KEY` |
| 3 | `BadContext` | `UNKNOWN` |
| 4 | `RecipientNotAllowed` | `RECIPIENT_NOT_ALLOWED` |
| 5 | `LimitExceeded` | `LIMIT_EXCEEDED` |
| 6 | `DailyLimitExceeded` | `DAILY_LIMIT_EXCEEDED` |
| 7 | `BadIntent` | `UNKNOWN` |
| 8 | `BadNextKey` | `UNKNOWN` |
| 9 | `BadLane` | `BAD_LANE` |
| 10 | `BadSignature` | `UNKNOWN` |
| 11 | `NotFound` | `UNKNOWN` |
| 12 | `DelayPending` | `PENDING` |
| 13 | `NoRecovery` | `UNKNOWN` |
| 14 | `BadNonce` | `UNKNOWN` |
| 15 | `BadGuardians` | `UNKNOWN` |
| 16 | `LaneBudgetExceeded` | `LIMIT_EXCEEDED` |
| 17 | `AlreadyInitialized` | `UNKNOWN` |
| 18 | `RecoveryPending` | `PENDING` |
