# Security

## Secrets

- Master seeds, fee-payer secrets, and signer tokens live in `.secrets/` and are gitignored.
- `.secrets` is mode 700. Secret files and `wallet.json` are mode 600.
- Owner and guardian seeds are random. Predictable repeated-byte seeds are rejected.
- Deploy scripts load Stellar identities from files and do not put Ed25519 seeds on argv.
- The signer binds to loopback only and requires a bearer token.
- Logs redact keys whose names look like secrets.
- `kleidi init` puts the owner and all three guardian seeds in one folder. Move them to separate devices, or whoever copies that folder controls the vault.
- Never print or commit seeds.

## Trust boundaries

- An agent with shell or file access on the same machine can read `.secrets`, including the owner key. See [docs/agents.md](docs/agents.md).
- Agents may call only `wallet_status`, `wallet_check`, `wallet_pay`, and `wallet_receipt`, plus `wallet_fetch` for sites the owner lists in `KLEIDI_FETCH_ORIGINS`. It refuses redirects.
- An x402 seller holds a signed payment for one amount to one approved address until it expires. It can collect once, or not at all. Its claims about payment are checked on chain.
- Passport secrets stay in `.secrets/passport/` and are never printed.
- Pool note secrets stay in `.secrets/pool/` and are stored encrypted. The key is in the same folder, so this protects a copied state file, not a stolen `.secrets` folder.
- A passport proof is an extra check. It does not replace the ML-DSA payment signature.
- Policy changes, freeze, and recovery stay on the CLI with owner or guardian ML-DSA keys.
- The contract enforces recipients, limits, rotation, freeze, and recovery.
- Canceling recovery restores the freeze state from before the proposal, unless a later freeze happened.
- `@kleidi/seller` holds no keys. It checks each payment on Stellar for success, token, recipient, amount, and age, and accepts it only from the account that sent it. For x402 it accepts only the exact payment the buyer signed, made after the request arrived, and does not trust the facilitator's answer. Each transaction works once. By default that record is in memory; several servers must share a `secret` and `store`.
- The passport API still checks payments through the buyer's wallet receipt, so it is a single-machine demo, not a pattern for real sellers.
- `wallet.fetch` never pays above `maxPrice`. The vault's recipient list applies as well.
- The dashboard (`kleidi ui`) listens on loopback only. Every request needs a random key from the link in the terminal, and requests under another host name are refused. Until the dashboard stops, whoever has the link can pay and can use any owner or guardian key that is still on that computer. If the folder has no wallet, the page can create one with test money. The browser is opened with a ticket that works once, so the real key is not visible in the list of running programs. It can run owner and guardian actions with the keys on that computer, and never sends keys, signed payments, or purchase challenges to the page.
- The website (kleidi.vercel.app/app) stores an email, the linked vault addresses, and the online wallets of each account. An online wallet's files, which include its payment, owner, and guardian keys, are encrypted in the browser with AES-256-GCM before they are saved. The random key for that is stored only in locked form: once under the wallet password (scrypt, N=2^17), and once under the key in the recovery file. The password and the recovery key are never sent, so neither Kleidi nor Supabase can open a wallet or reset its password.
- An online wallet trusts the page that kleidi.vercel.app serves. Someone who could change that page could read the password as it is typed. All of the wallet's keys, including the guardians', are also in one place. For more protection, keep the wallet on your own computer and move the owner and guardian keys elsewhere.
- An online wallet is saved before anything is sent to Stellar or a seller, and each save must follow the one before it. A closed tab or a second device cannot cause a double payment.
- A connection file lets one computer pay from an online wallet. It holds the key and fee account of one lane, not encrypted, and never the owner or guardian keys. Whoever has it can pay approved addresses, up to that lane's daily budget and the vault's limits. Replacing the keys ends it.
- Purchases from an online wallet go through a relay on the website (`api/relay.js`), because browsers cannot read most other sites. It needs a login, reaches only public https addresses, and sees the request and the reply, but no key.
- For a wallet on the owner's computer, the website can connect to the dashboard on the owner's computer with a separate key, which the browser keeps until logout. With it, the website can read the wallet, freeze it, start and stop the signer, and pay within the vault's rules. Everything else, such as new limits or addresses, needs a click on the dashboard itself, which other websites cannot make. So a stolen email account or a hacked website could still spend up to your daily limit at approved addresses, but could not raise the limit or add an address.
- The demo requires POST and a loopback demo token. The passport helper pays only a caller-pinned recipient, amount, and network.
- Recovery cannot overwrite an in-flight proposal. A freeze during the recovery delay survives execute. The owner can unfreeze.
- Lane spend resets each UTC day.
- A used payment key can never work again in its vault. The vault accepts only a lane's current key at its current step. Every way to install a key (a payment, a new lane, or a recovery) refuses one that any lane uses now or ever used. The record of the last used key sits in the lane until it gets a permanent entry of its own, so there is no moment without it.
- Records of used keys, pool leaves, and nullifiers can be archived after about a week without use. Stellar restores an archived entry before a transaction can read it, so a used key or nullifier never looks unused.
- The vault rejects a bare transfer to the pool. Pool deposits must include the commitment.
- Pool withdraw nullifiers identify the note. Recipient and amount stay bound in the proof.
- Passport proofs are verified on chain. The contract consumes the nullifier. Local consume stays exclusive so two concurrent verifies cannot both accept the same proof.
- A `requestId` is signed at a new step only when another confirmed payment used the old step, so an unconfirmed payment cannot be paid twice.
- Each guardian recovery installs a freshly generated master seed.
- A stolen master seed can derive every future lane key. Rotation does not help in that case.

## Reporting

This repository is not a production custody system. Do not use it with real funds.
