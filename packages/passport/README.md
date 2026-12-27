# @kleidi/passport

Optional zero-knowledge passports for [Kleidi](https://github.com/Samped/kleidi). Experimental, testnet only, and not audited.

```bash
npm install @kleidi/sdk @kleidi/passport
```

`wallet.prove` in `@kleidi/sdk` uses this package when it is installed. It also needs compiled circuits. See [the guide](https://github.com/Samped/kleidi/blob/main/docs/pool-and-passport.md).

This package is MIT, but it depends on `snarkjs` and `circomlibjs`, which are GPL-3.0.
