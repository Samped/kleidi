# CLI reference

```bash
npx kleidi <command>
```

Run it in the folder that holds `.secrets`, or set `KLEIDI_HOME` to that folder. In a clone of the repository, use `npm run cli -- <command>`.

Amounts are in stroops, except the options of `init`. 10,000,000 stroops is 1 XLM or 1 USDC.

## Set up

| Command | What it does |
| --- | --- |
| `init` | Makes keys, deploys and funds a vault, and starts the signer. If it stops halfway, run it again |
| `connect <file>` | Uses your [online wallet](dashboard.md#use-your-online-wallet-on-a-computer) on this computer, and starts the signer. Option: `--port` |
| `start` | Runs the signer in the background |
| `stop` | Stops it |
| `signer` | Runs the signer in this terminal, so you can see its log |
| `ui` | Opens the [dashboard](dashboard.md). It can also create your wallet. Options: `--port`, `--demo`, `--no-open` |

`init` has options for limits, recipients, the token, and more. They are listed in [Configuration](configuration.md#choices-made-at-setup).

## Pay

| Command | What it does |
| --- | --- |
| `status` | Shows the balance, limits, and whether the vault is frozen |
| `check <to> <amount>` | Tests a payment without making it |
| `pay <to> <amount> [requestId]` | Pays an approved address |
| `fetch <url> <maxPrice> [requestId]` | Gets a URL and pays if asked |
| `receipt <requestId>` | Shows a payment and checks it on Stellar |
| `recover-pending` | Settles payments whose result was unknown |

```bash
npx kleidi pay G... 1000000 order-1001
npx kleidi fetch https://api.example.com/data 1000000 report-42
```

## Owner

These need `owner.seed` in `.secrets`.

| Command | What it does |
| --- | --- |
| `set-policy <maxPayment> <dailyLimit> <recipient...>` | Replaces your limits and the whole recipient list |
| `add-lane [laneId]` | Adds a lane, 1 to 7, with its own fee account |
| `freeze` | Stops all payments |
| `unfreeze` | Allows them again |
| `cancel-recovery` | Stops a recovery during its delay |

## Guardians

| Command | What it does |
| --- | --- |
| `recover` | Replaces every payment key. Needs two guardian seeds. See [Freeze and recover](recovery.md#replace-every-key) |

## Advanced

| Command | What it does |
| --- | --- |
| `freeze-conflict` | A test that freezes your vault. It signs two different payments with the current key and shows both to the vault, which freezes itself. Undo it with `unfreeze` |
| `prove <policy> <provider> <requestId>` | Makes a [passport](pool-and-passport.md) proof. Needs the optional `@kleidi/passport` package |

## Output

Results are JSON on standard output. Errors go to standard error as `CODE: message`, with a hint, and the command exits with status 1. The codes are in [Errors](errors.md).
