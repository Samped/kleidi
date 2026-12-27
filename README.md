# Kleidi

Agent wallet infrastructure for Stellar. **Testnet only.** This is not audited code.

Give an agent a policy-controlled vault. The agent never sees keys. Payments need an ML-DSA-65 signature, and each success rotates to a new key.

## What you need

- Rust 1.91+ with `wasm32v1-none`
- Stellar CLI 30+
- Node.js 22+

```bash
npm install
```

## Make a test payment

1. Deploy the vault and write local secrets:

```bash
npm run deploy:vault
```

If Friendbot times out after deploy, fund the `C...` vault address from `.secrets/wallet.json` and continue.

2. Start the signer in another terminal:

```bash
npm run signer
```

3. Pay the approved recipient:

```bash
npm run cli -- status
RECIPIENT=$(python3 -c 'import json; print(json.load(open(".secrets/wallet.json"))["recipient"])')
npm run cli -- pay "$RECIPIENT" 1000000 readme-1
npm run cli -- receipt readme-1
```

The same `requestId` never pays twice. If a payment is sent but not confirmed in time, it stays `submitted` and the lane waits until it lands or expires. Run `npm run cli -- recover-pending` to settle it.

## Owner actions

```bash
npm run cli -- freeze
npm run cli -- unfreeze
npm run cli -- recover
npm run cli -- cancel-recovery
npm run cli -- set-policy <maxPayment> <dailyLimit> <recipient...>
```

`set-policy` replaces the whole recipient list. Include the pool address if you want to keep making pool deposits.

## Agent tools

```bash
npm run agent
npm run agent -- "pay a stranger" GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H
npm run mcp
npm run agent:mcp
```

Allowed tools: `wallet_status`, `wallet_check`, `wallet_pay`, `wallet_receipt`. Policy changes, recovery, and key export stay off the agent interface.

## Demo

```bash
npm run signer
npm run demo
```

Open http://127.0.0.1:8788 and follow the buttons.

## Private pool

The pool holds fixed 1,000,000 stroop notes. The vault authorizes `pool.deposit` together with the matching token transfer. A deposit inserts a Poseidon commitment. A withdraw needs a Groth16 proof that the note is in the tree. The nullifier is bound to the note, so a spent note cannot be withdrawn again to another recipient. Notes are stored encrypted locally, and are saved before the deposit is sent. After a note is in the pool, vault payment rules do not apply to the withdraw. A few deposits give weak privacy. The proof system is not quantum-resistant.

```bash
npm run setup:pool
npm run deploy:pool
npm run test:pool
npm run test:pool-live
npm run sync:pool
```

`setup:pool` makes new withdraw keys, which only work with a pool deployed afterwards. Notes in an older pool need the old keys, which are saved in `circuits/build/backup-withdraw-*`. `sync:pool` copies the on-chain leaves and keeps your notes.

## Agent passport

The passport is a real Groth16 proof. An issuer puts a Poseidon commitment on an approved list. The agent proves membership and non-expiry without revealing which commitment it is. The expiry time is public, so a passport with an unusual expiry can still stand out. The proof is bound to the provider and the request id. The passport API verifies the proof on a Soroban contract, which consumes the nullifier, then requires a Kleidi payment whose Stellar transaction is checked on testnet. Payment still needs the vault ML-DSA signature. The passport does not hide the vault address, amount, or recipient. Common ZK on Stellar is not quantum-resistant. The local setup is a demo ceremony, not a production powers-of-tau event.

```bash
npm run setup:passport
npm run test:passport
npm run deploy:passport
npm run signer
npm run passport-api
npm run demo
```

Then use demo buttons 7 and 8. Run `deploy:passport` again after every `setup:passport`, because the keys must match the contract.

## Tests

```bash
npm test                 # everything that runs offline
npm run test:encoding
npm run test:signer
npm run test:sdk
npm run test:contracts
npm run test:mcp
npm run test:crash
npm run test:lanes
npm run test:passport
npm run typecheck
```

See [ARCHITECTURE.md](ARCHITECTURE.md) and [SECURITY.md](SECURITY.md).

## Encoding

See [ENCODING.md](ENCODING.md). Rust and TypeScript must keep matching vectors.

## Limits of this design

- Testnet only
- Fee payer and source account still use Ed25519
- A stolen master seed can derive every future lane key
- x402 public facilitators may still reject smart-account payments
- Independent review is required before real money
- Passport proofs use BN254 Groth16 and are not quantum-resistant
- The local passport setup is not a production trusted ceremony
