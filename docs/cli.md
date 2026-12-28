# CLI reference

```bash
npx kleidi <command>
```

Run it in the folder that holds `.secrets`, or set `KLEIDI_HOME` to that folder. In a clone of the repository, use `npm run cli -- <command>`.

## Amounts

| You type | It means |
| --- | --- |
| `0.1`, `5xlm`, or `5usdc` | Coins. The unit must be the wallet's own token |
| `1000000`, a whole number without a unit | Stroops. 10,000,000 stroops is 1 XLM or 1 USDC |
| `--daily-limit 20`, or any other option | Coins, always |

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
| `payments` | Lists what this computer paid, newest first. Options: `--limit`, `--json` |
| `check <to> <amount>` | Tests a payment without making it |
| `pay <to> <amount> [requestId]` | Pays an approved address |
| `fetch <url> <maxPrice> [requestId]` | Gets a URL and pays if asked |
| `receipt <requestId>` | Shows a payment and checks it on Stellar |
| `recover-pending` | Settles payments whose result was unknown |

```bash
npx kleidi pay G... 0.1 order-1001
npx kleidi fetch https://api.example.com/data 0.1 report-42
```

`payments` knows only what was paid from this folder. The [online dashboard](dashboard.md#your-online-account) shows every payment of the last week, from any computer.

## Look at the rules

| Command | What it does |
| --- | --- |
| `limits` | Shows the most in one payment and in 24 hours, and what is spent |
| `recipients` | Lists the addresses the agent may pay |
| `lanes` | Shows each lane's next key fingerprint and daily budget |

Add `--json` to any of them for a script.

## Connect an agent

| Command | What it does |
| --- | --- |
| `agent` | Adds the wallet to `.mcp.json` in this folder, for Claude Code and other MCP agents. Other settings in the file stay as they are |

```bash
npx kleidi agent
npx kleidi agent --site https://api.example.com
```

With `--site`, the agent may also buy from that site. Repeat it for more sites. `--print` shows the settings without saving them. See [Connect an agent](agents.md).

## Owner

These need `owner.seed` in `.secrets`. On a computer that uses your online wallet, change the rules in the online dashboard instead.

| Command | What it does |
| --- | --- |
| `limits --max-payment <coins> --daily-limit <coins>` | Changes one limit or both. Everything else stays |
| `allow <address...>` | Adds approved addresses |
| `disallow <address...>` | Removes them. A wallet keeps at least one |
| `set-policy <maxPayment> <dailyLimit> <recipient...>` | Replaces your limits and the whole recipient list |
| `add-lane [laneId]` | Adds a lane with its own fee account. Takes the next free lane, and 20 coins a day, unless you give a number from 1 to 7 or `--budget` |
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

Results are JSON on standard output. `payments`, `limits`, `recipients`, `lanes`, and rule changes print plain text unless you add `--json`. Errors go to standard error as `CODE: message`, with a hint, and the command exits with status 1. The codes are in [Errors](errors.md).
