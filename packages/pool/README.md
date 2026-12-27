<p align="center"><a href="https://github.com/Samped/kleidi"><img src="https://raw.githubusercontent.com/Samped/kleidi/main/site/logo-light.svg" alt="Kleidi" width="260"></a></p>

# @kleidi/pool

**Experimental private payments for Kleidi.**

This package makes the notes and zero-knowledge proofs for Kleidi's private pool: money goes in from your vault, and comes out without showing which deposit it was. Privacy is weak while few people use the pool.

It needs a clone of the repository, a deployed pool contract, and compiled circuits, which are not on npm. See [the guide](https://github.com/Samped/kleidi/blob/main/docs/pool-and-passport.md).

**License note:** this package is MIT, but it depends on `snarkjs` and `circomlibjs`, which are GPL-3.0. Its proofs are not quantum-resistant.

[How it works](https://github.com/Samped/kleidi/blob/main/docs/how-it-works.md) · [Source code](https://github.com/Samped/kleidi/tree/main/packages/pool)

## Status

Version 0.1 is a testnet preview. It has not been independently audited and refuses to run on mainnet, so use it with test money only. See [Security](https://github.com/Samped/kleidi/blob/main/SECURITY.md).

## License

MIT
