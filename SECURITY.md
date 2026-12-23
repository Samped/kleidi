# Security

Kleidi is testnet-only hackathon software. It is not audited.

## Secrets

- Master seeds, fee-payer secrets, and signer tokens live in `.secrets/` and are gitignored.
- The signer binds to loopback only and requires a bearer token.
- Logs redact keys whose names look like secrets.
- Never print or commit seeds.

## Trust boundaries

- Agents may call only `wallet_status`, `wallet_check`, `wallet_pay`, and `wallet_receipt`.
- Passport secrets stay in `.secrets/passport/` and are never printed.
- Pool note secrets stay in `.secrets/pool/` and are stored encrypted.
- A passport proof is an extra check. It does not replace the ML-DSA payment signature.
- Policy changes, freeze, and recovery stay on the CLI with owner or guardian ML-DSA keys.
- The contract enforces recipients, limits, rotation, freeze, and recovery.
- A stolen master seed can derive every future lane key. Rotation does not help in that case.

## Reporting

This repository is not a production custody system. Do not use it with real funds.
