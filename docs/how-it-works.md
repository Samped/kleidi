# How it works

A normal wallet has one key. Whoever copies it can empty the wallet at any time. Kleidi changes the key after every payment, so a key that has been used is worth nothing.

We call this the **Enigma principle**, after the machine whose rotors moved with every letter typed. Only that idea comes from Enigma. The signatures are ML-DSA-65, a modern standard built to resist quantum computers.

## One payment, step by step

```js
await wallet.pay({ to: "G...", amount: usdc("0.1"), requestId: "order-1001" });
```

1. **The SDK picks a lane** that is free and has enough budget left today.
2. **The signer signs.** It uses the lane's current key. One signature covers the payment and the fingerprint of the next key.
3. **The fee account sends** the transaction to Stellar and pays the network fee.
4. **The vault checks** the key, your limits, and the signature.
5. **The vault changes the key.** From now on it accepts only the next one. It remembers every used key for good and refuses to install one again, on any lane.
6. **Stellar moves the money.** If any check fails, nothing moves and the key stays the same.

Most payments take 5 to 15 seconds.

## What the vault checks

The order is the same as in the contract:

```rust
if frozen { return Err(Error::Frozen); }
if key_hash(&signature.public_key) != lane.key_hash { return Err(Error::BadKey); }
if !recipient_allowed(&to) { return Err(Error::RecipientNotAllowed); }
if amount > max_payment { return Err(Error::LimitExceeded); }
if rolling_spend() + amount > daily_limit { return Err(Error::DailyLimitExceeded); }
if lane.spent + amount > lane.budget { return Err(Error::LaneBudgetExceeded); }
verify_mldsa(&signature.public_key, &message, &signature.sig);
retire_key(&lane);
lane.key_hash = signature.next_key_hash;
lane.step += 1;
```

This is shortened. The full version is `__check_auth` in `contracts/vault/src/lib.rs`. [Limits](limits.md) explains each rule.

## Why a payment is never made twice

Networks fail, so programs retry. Two things keep a retry safe:

- **Only one payment can succeed per key.** If two are sent with the same key, the vault accepts one.
- **The signer remembers your `requestId`.** It writes each payment down before signing. It will not sign the same `requestId` with a new key unless it knows the first attempt was never paid.

So always pass your own `requestId`, and reuse it when you retry. A new `requestId` is a new payment.

## Lanes

A lane makes one payment at a time, because each payment needs the key that the previous one locked in. For payments that run side by side, add lanes. A vault can have eight. See [Configuration](configuration.md#lanes).

## Who can do what

| | Agent | Signer | Owner | Two guardians |
| --- | --- | --- | --- | --- |
| Pay approved addresses, within limits | Asks | Signs | | |
| Change limits or recipients | | | Yes | |
| Freeze | | | Yes | Yes, in the contract |
| Unfreeze | | | Yes | |
| Add a lane | | | Yes | |
| Replace every payment key | | | Can cancel | Yes |

## What Kleidi protects against

| If this happens | Then |
| --- | --- |
| Your agent is tricked by a prompt | It can still pay only approved addresses, up to your limits |
| Someone steals a used payment key | The vault refuses it |
| Your program crashes during a payment | Retry with the same `requestId` |
| Someone copies the signer's master seed | They can pay approved addresses within your limits until you [freeze and recover](recovery.md) |
| Quantum computers can break ordinary keys | Payments, owner actions, and guardian actions use post-quantum signatures |

## What it does not protect against

- **A stolen owner key.** The owner can change the limits. Keep that key off the agent's computer.
- **An approved seller that cheats.** The vault checks who is paid, not what you receive.
- **An agent that can read your files.** It can copy `.secrets`. See [Connect an agent](agents.md#keep-keys-away-from-the-agent).
- **The fee account.** It uses an ordinary Stellar key, which is not post-quantum. It holds only money for fees and cannot move money out of the vault.
- **Bugs we have not found.** The code is not audited. Use test money only.
