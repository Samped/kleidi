# Limits

The vault checks these rules on every payment. They live in the contract, so an agent cannot talk its way past them, and a bug in your own code cannot either.

## What every payment has to pass

| Rule | What it does | Enforced by | Error you get |
| --- | --- | --- | --- |
| Approved addresses | Pays only the addresses on your list | Contract | `RECIPIENT_NOT_ALLOWED` |
| Payment cap | Sets the largest single payment | Contract | `LIMIT_EXCEEDED` |
| Daily cap | Sets the most it can spend in 24 hours | Contract | `DAILY_LIMIT_EXCEEDED` |
| Lane budgets | Gives each lane its own daily budget | Contract | `LIMIT_EXCEEDED` |
| One-time key | Refuses every key except the current one | Contract | `BAD_KEY` |
| Freeze | Stops all payments until the owner unfreezes | Contract | `FROZEN` |
| No double payments | Never pays the same `requestId` twice | Signer | `ALREADY_PAID` |

`wallet.fetch` adds one more: it never pays above the `maxPrice` you pass. That gives `PRICE_TOO_HIGH`.

When a rule stops a payment, no money moves and no key is used up.

## Set your limits

At setup, amounts are in whole coins:

```bash
npx kleidi init --recipient G... --max-payment 1 --daily-limit 10
```

Later, change one thing at a time. The rest stays as it is:

```bash
npx kleidi limits --daily-limit 20
npx kleidi allow G...new
npx kleidi disallow G...old
```

`npx kleidi limits` and `npx kleidi recipients` show the rules as they are now. To replace the limits and the whole list in one step, use [`set-policy`](cli.md).

Changes need the owner key. Agents have no tool for them.

## Choose good limits

Pick numbers you could afford to lose if the agent is tricked, because an approved address can still receive money you did not mean to send.

- **Payment cap:** a little above your most expensive normal purchase.
- **Daily cap:** about twice a normal day.
- **Recipients:** only sellers you use now. Remove old ones.

## How the daily cap counts

The vault adds up spending by the hour over the last 24 hours, so a payment stops counting about a day after it was made. It does not reset at midnight.

```js
const spent = await wallet.spentLastDay(); // in stroops
```

## Lane budgets

Each lane also has its own budget, which resets at midnight UTC. Lanes made by `init` get the daily limit as their budget. Lanes from `add-lane` get 20 coins, or what you give with `--budget`. The vault's daily cap still covers all lanes together, so more lanes never let an agent spend more than the daily cap.

A lane budget cannot be changed after the lane is made. If you raise the daily limit, older lanes keep their old budget. Adding a lane gives you more room.

## Check before you pay

```js
await wallet.check({ to: "G...", amount: usdc("0.5") });
```

This tests the freeze, the payment cap, the recipient, and the balance, and pays nothing. It does not test the daily cap or lane budgets. `pay` finds those before it sends anything.

## Let agents buy from new sellers

An agent cannot pay a seller you have not approved. If it meets one, it gets `RECIPIENT_NOT_ALLOWED` with the address in the message. Have it ask you, then add the address with `npx kleidi allow <address>`.
