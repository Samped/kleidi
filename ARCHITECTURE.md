# Architecture

```
agent / framework
  -> @kleidi/mcp   (no keys)
    -> @kleidi/sdk
      -> @kleidi/signer  (loopback, bearer token)
      -> fee payer / Stellar testnet
        -> token.transfer
          -> vault.__check_auth
```

## Packages

| Package | Responsibility |
| --- | --- |
| `contracts/vault` | Policy, rotation, freeze, recovery, pool deposits |
| `contracts/pool` | Private notes, on-chain Groth16 withdraw |
| `contracts/passport` | On-chain passport verify and nullifier consume |
| `@kleidi/encoding` | Frozen payment and owner message bytes |
| `@kleidi/signer` | Seed, HKDF lane keys, receipts, crash records |
| `@kleidi/sdk` | Choose a lane, simulate, authorize, submit, pay for APIs, typed errors, local wallet |
| `@kleidi/seller` | Put a price on a route and check payments on Stellar |
| `@kleidi/shared` | Network settings, payment claim format, file helpers |
| `@kleidi/mcp` | Agent tools only |
| `kleidi` CLI | Setup, signer control, payments, owner and guardian actions |
| `@kleidi/passport` | Optional add-on: issuer tree, Groth16 prove, provider verify |

## The Enigma principle

Our name for changing the key after every payment, after the machine whose rotors moved with every letter typed.

1. The current ML-DSA-65 key signs the payment together with the hash of the next key.
2. The vault checks the signature, and makes the next key's hash the only one it accepts on that lane. It keeps the used key's hash for good, and refuses every attempt to install that key again: by a payment, a new lane, or a recovery.
3. A used key is refused from then on.

Only the idea of constant change comes from Enigma. The cryptography has nothing in common with it. Every key comes from the signer's master seed, so the principle protects against a stolen payment key, not a stolen seed. See [Recovery](#recovery).

## Lanes

Each lane has its own one-time key chain and makes one payment at a time. The SDK picks the least busy lane with enough budget. Stellar accepts one transaction at a time per source account, so each lane has its own fee account. Payments that would share a lane or a fee account wait for each other. A retry always returns to the lane that first used its `requestId`.

## Paying a seller

```
buyer                                   seller
  GET /data                       ->
                                  <-    402 + signed challenge (price, address, token, resource, time)
  pay on Stellar
  sign(challenge, tx hash)        ->    check signature, transaction, amount, age, and first use
                                  <-    200 + content
```

The signature comes from the fee account that sent the transaction. This proves who paid without sharing any vault key.

The seller also offers x402. There the buyer's payment goes to a facilitator, which sends it. The seller then finds that exact signed payment on Stellar, in a ledger later than the request, before it delivers. Later matters because finished payments are public, and anyone could copy one.

## Paying an x402 seller

`wallet.fetch` signs a transfer and gives it to the seller in the `PAYMENT-SIGNATURE` header. The seller's facilitator puts it in its own transaction and sends it, so Kleidi does not know the hash in advance. The signer records the payment as `handedOver` before it leaves, and the lane stays locked until one of these is proven on chain:

- A transaction used that payment's one-time key: confirmed.
- The signature expired and the lane's step did not move: never paid.

Facilitators cap the network fee at 50,000 stroops by default. Storage rent is the largest part of ours, and its price changes with the size of the whole network. So the vault packs its hourly spending into 500 bytes, and holds the hash of the last used key in the lane itself. The next payment on the lane moves it to a permanent record of its own. Before an x402 payment, the SDK has that done in a separate transaction (`record_used_key`), so the payment itself stays below the cap. The SDK also renews the vault's storage in a separate transaction when less than two days are left, because a payment that did it would exceed the cap.

## Busy RPC servers

All packages connect through `openRpc` in `@kleidi/encoding`. It retries reads. It repeats a send only when the server clearly refused it. After an unclear result, the payment stays `submitted` until the chain shows what happened.

## Agent passport

`wallet.prove("verified-business")` builds a Groth16 proof that the agent holds an unrevoked issuer commitment, that the passport has not expired, and that the proof is bound to a provider and request id. The paid passport API checks the payment on Stellar testnet, then verifies the proof on `contracts/passport`, which consumes the nullifier. ML-DSA still authorizes money movement. The proof does not hide vault address, amount, or recipient.

## Recovery

`propose` recovers a single-lane vault. `propose_lanes` installs one new key hash per existing lane, derived from a new master seed. `execute` writes those keys after the delay and unfreezes. Canceling recovery restores the freeze state from before the proposal.

## Private pool

`contracts/pool` holds a fixed denomination. The vault `__check_auth` allows a deposit only as `pool.deposit` plus the matching token transfer. Deposit pulls tokens and inserts a Poseidon commitment into an incremental Merkle tree. Withdraw verifies a Groth16 proof on chain, checks the root and a note-bound nullifier, and pays an allowed recipient. Recipient and amount are bound through a payout hash. The fee payer can relay the withdraw. After the note is in the pool, vault recipient and spend checks do not apply to the withdraw. Privacy is weak while the anonymity set is small.
