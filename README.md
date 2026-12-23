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

The same `requestId` never pays twice.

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

The pool holds fixed 1,000,000 stroop notes. A deposit inserts a Poseidon commitment. A withdraw needs a Groth16 proof that the note is in the tree, and a nullifier stops reuse. Notes are stored encrypted locally. Vault payment rules do not automatically apply inside the pool. A few deposits give weak privacy. The proof system is not quantum-resistant.

```bash
npm run setup:pool
npm run deploy:pool
npm run test:pool
npm run test:pool-live
```

## Agent passport

The passport is a real Groth16 proof. An issuer puts a Poseidon commitment on an approved list. The agent proves membership and non-expiry without revealing which commitment it is. The proof is bound to the provider and the request id. Payment still needs the vault ML-DSA signature. The passport does not hide the vault address, amount, or recipient. Common ZK on Stellar is not quantum-resistant. The local setup is a demo ceremony, not a production powers-of-tau event.

```bash
npm run setup:passport
npm run test:passport
npm run signer
npm run passport-api
npm run demo
```

Then use demo buttons 7 and 8.

## Tests

```bash
npm run test:encoding
npm run test:signer
npm run test:vault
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
