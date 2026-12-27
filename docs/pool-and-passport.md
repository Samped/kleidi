# Private pool and passport

Two experimental extras. They are not part of `kleidi init`. They need a clone of this repository, Rust, and the Stellar CLI, and run on testnet only. The setup commands also need [circom](https://docs.circom.io) and the powers-of-tau file `circuits/ptau/ppot_0080_14.ptau`, which is not in git.

## Private pool

The pool holds notes of one fixed size: 1,000,000 stroops, or the value of `KLEIDI_POOL_AMOUNT` when you deploy it. The vault authorizes `pool.deposit` together with the matching token transfer. A deposit inserts a Poseidon commitment. A withdraw needs a Groth16 proof that the note is in the tree. The nullifier is bound to the note, so a spent note cannot be withdrawn again to another recipient. Notes are stored encrypted locally, and are saved before the deposit is sent. After a note is in the pool, vault payment rules do not apply to the withdraw. A few deposits give weak privacy. The proof system is not quantum-resistant.

```bash
npm run setup:pool
npm run deploy:pool
npm run test:pool
npm run test:pool-live
npm run sync:pool
```

`setup:pool` makes new withdraw keys, which only work with a pool deployed afterwards. Notes in an older pool need the old keys, which are saved in `circuits/build/backup-withdraw-*`. `sync:pool` copies the on-chain leaves and keeps your notes.

## Agent passport

The passport is an optional add-on. `wallet.prove` needs `npm install @kleidi/passport`, which brings in GPL-3.0 libraries. The rest of the SDK does not use it. A clone of this repository already includes it.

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
