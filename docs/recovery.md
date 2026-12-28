# Freeze and recover

What to do when something looks wrong. Practise on testnet before you need it.

## Something is wrong right now

Freeze first. It stops every payment, on every lane:

```bash
npx kleidi freeze
```

Then find out what happened:

| What happened | What to do |
| --- | --- |
| The agent was tricked, but nobody saw your files | Fix the agent, check recipients with the [dashboard](dashboard.md), then `npx kleidi unfreeze` |
| Someone may have copied the signer's seed | [Replace every key](#replace-every-key) |
| Someone may have copied the owner key | [Move your money](#the-owner-key-leaked) |

Freezing needs the owner key. While frozen, every payment fails with `FROZEN`.

## Replace every key

Guardians can give the vault a completely new set of payment keys. You need two of the three guardian keys.

```bash
npx kleidi recover
```

1. The vault freezes, and the new keys are proposed.
2. The recovery delay passes. If it is under a minute, the command waits. Otherwise it prints a time, and you run the same command again after that.
3. The new keys are installed on every lane. The old seed can no longer pay.

The vault then accepts payments again. If you froze it during the delay, it stays frozen until you unfreeze it.

**If you did not start it,** the owner can stop it during the delay:

```bash
npx kleidi cancel-recovery
```

The vault goes back to how it was before the proposal.

## Choose the delay

The delay is the owner's time to notice and cancel a recovery they did not ask for. You choose it once, at setup:

```bash
npx kleidi init --recovery-delay 86400
```

The default is 15 seconds, which only suits testing. Use hours or days for anything longer lived.

## The owner key leaked

The owner key cannot be replaced. Freeze does not help, because the same key can unfreeze. Make a new vault, move your money to it, and update your agents.

Payments go only to approved addresses, so the owner must first approve the new vault's address with `npx kleidi allow <address>`. Move the money in payments up to your cap.

## Where to keep each key

`init` puts every key in `.secrets` on one computer. Before the wallet matters to you, spread them out:

| File | Keep it |
| --- | --- |
| `signer/master.seed` | On the computer that pays |
| `fee-payer.secret`, `fee-payer-*.secret` | On the computer that pays |
| `signer.token` | On the computer that pays |
| `owner.seed` | On another device. Bring it back only for owner commands |
| `guardian1.seed`, `guardian2.seed`, `guardian3.seed` | In three different places |

`recover` reads `guardian1.seed` and `guardian2.seed` from `.secrets`. If one of those is lost, copy the third guardian's file under the missing name.

> **Keep a backup of the owner and guardian keys.** Without them, nobody can change your limits or replace your keys, including us.

## A payment is stuck

This is not a leak. The payment was sent, but its result is not known yet:

```bash
npx kleidi recover-pending
```

It checks Stellar and settles each waiting payment without paying twice. If it says `stillInFlight`, wait a few minutes and run it again.
