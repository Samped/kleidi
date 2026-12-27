<p align="center"><a href="https://github.com/Samped/kleidi"><img src="https://raw.githubusercontent.com/Samped/kleidi/main/site/logo-light.svg" alt="Kleidi" width="260"></a></p>

# @kleidi/passport

**Optional zero-knowledge passports for Kleidi agents.**

An agent can prove that an issuer approved it, without revealing which approved agent it is. This add-on for [Kleidi](https://www.npmjs.com/package/kleidi) is experimental.

```bash
npm install @kleidi/sdk @kleidi/passport
```

`wallet.prove` in the SDK uses this package when it is installed. It also needs compiled circuits, which are not on npm. See [the guide](https://github.com/Samped/kleidi/blob/main/docs/pool-and-passport.md).

**License note:** this package is MIT, but it depends on `snarkjs` and `circomlibjs`, which are GPL-3.0. Its proofs are not quantum-resistant.

[How it works](https://github.com/Samped/kleidi/blob/main/docs/how-it-works.md) · [Source code](https://github.com/Samped/kleidi/tree/main/packages/passport)

## Status

Version 0.1 is a testnet preview. It has not been independently audited and refuses to run on mainnet, so use it with test money only. See [Security](https://github.com/Samped/kleidi/blob/main/SECURITY.md).

## License

MIT
