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
| `@kleidi/sdk` | Simulate, authorize, submit, typed errors |
| `@kleidi/mcp` | Agent tools only |
| `kleidi` CLI | Owner and guardian actions |
| `@kleidi/passport` | Issuer tree, Groth16 prove, provider verify |

## Agent passport

`wallet.prove("verified-business")` builds a Groth16 proof that the agent holds an unrevoked issuer commitment, that the passport has not expired, and that the proof is bound to a provider and request id. The paid passport API checks the payment on Stellar testnet, then verifies the proof on `contracts/passport`, which consumes the nullifier. ML-DSA still authorizes money movement. The proof does not hide vault address, amount, or recipient.

## Recovery

`propose` recovers a single-lane vault. `propose_lanes` installs one new key hash per existing lane, derived from a new master seed. `execute` writes those keys after the delay and unfreezes. Canceling recovery restores the freeze state from before the proposal.

## Private pool

`contracts/pool` holds a fixed denomination. The vault `__check_auth` allows a deposit only as `pool.deposit` plus the matching token transfer. Deposit pulls tokens and inserts a Poseidon commitment into an incremental Merkle tree. Withdraw verifies a Groth16 proof on chain, checks the root and a note-bound nullifier, and pays an allowed recipient. Recipient and amount are bound through a payout hash. The fee payer can relay the withdraw. After the note is in the pool, vault recipient and spend checks do not apply to the withdraw. Privacy is weak while the anonymity set is small.
