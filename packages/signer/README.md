<p align="center"><a href="https://github.com/Samped/kleidi"><img src="https://raw.githubusercontent.com/Samped/kleidi/main/site/logo-light.svg" alt="Kleidi" width="260"></a></p>

# @kleidi/signer

**The program that signs Kleidi payments with one-time keys.**

[Kleidi](https://www.npmjs.com/package/kleidi) is a quantum-resistant wallet for AI agents on Stellar. The signer makes a new ML-DSA-65 key for every payment and writes each payment down before signing, so a retry is never paid twice. It listens only on your own computer and needs a password.

Most people do not install this package directly. Start with [`kleidi`](https://www.npmjs.com/package/kleidi) and [`@kleidi/sdk`](https://www.npmjs.com/package/@kleidi/sdk), which include it. To start it, run:

```bash
npx kleidi start
```

[How it works](https://github.com/Samped/kleidi/blob/main/docs/how-it-works.md) · [Source code](https://github.com/Samped/kleidi/tree/main/packages/signer)

## Status

Version 0.1 is a testnet preview. It has not been independently audited and refuses to run on mainnet, so use it with test money only. See [Security](https://github.com/Samped/kleidi/blob/main/SECURITY.md).

## License

MIT
