# Kleidi byte encoding

This is the single encoding used by the vault contract and the TypeScript SDK.

## Payment message

```
message = sha256(
  "kleidi-v1"
  || network_id            // 32 bytes, sha256(network passphrase)
  || vault_address         // UTF-8 bytes of the C... strkey
  || lane_id               // u32 big-endian
  || step                  // u64 big-endian
  || signature_payload     // 32 bytes from the Soroban auth entry
  || next_key_hash         // 32 bytes
  || intent_hash           // 32 bytes
)
```

`lane_id` is included from the first encoding so later payment lanes do not change the signed bytes. Lane 0 is the default lane.

ML-DSA-65 signs `message` with an empty FIPS 204 context.

## Intent hash

```
intent_hash = sha256(XDR(ScVec[
  token_address,
  symbol "transfer",
  from_address,
  to_address,
  amount_i128
]))
```

`from_address` must be the vault.

## Deposit intent hash

A vault pool deposit is two auth contexts: `pool.deposit(vault, commitment)` and `token.transfer(vault, pool, denomination)`. The signed intent is:

```
deposit_intent_hash = sha256(
  "kleidi-deposit"
  || pool_address          // UTF-8 bytes of the C... strkey
  || vault_address         // UTF-8 bytes of the C... strkey
  || commitment            // 32 bytes
)
```

A lone `token.transfer` to the configured pool is rejected so funds cannot land in the pool without a commitment.

## Signature ScVal

`__check_auth` expects a Soroban contracttype map with keys in sorted order:

- `intent_hash`: bytes 32
- `lane_id`: u32
- `next_key_hash`: bytes 32
- `public_key`: bytes 1952
- `sig`: bytes 3309
- `signature_payload`: bytes 32

`signature_payload` is included so a later conflict report can re-verify the original signatures. `__check_auth` requires it to equal the host payload.

## Owner, freeze, and recovery messages

```
sha256(domain || network_id || vault_address_utf8 || nonce_u64be [|| extra])
```

| Action | Domain | Extra |
| --- | --- | --- |
| Owner freeze | `kleidi-freeze` | none |
| Owner unfreeze | `kleidi-unfreeze` | none |
| Set policy | `kleidi-policy` | sha256(policy XDR) |
| Propose recovery | `kleidi-recover` | sha256(XDR of the new key-hash vector) |
| Cancel recovery | `kleidi-cancel` | none |

Single-lane `propose(new_key_hash)` wraps the hash in a one-element vector, then uses the same recovery extra.
