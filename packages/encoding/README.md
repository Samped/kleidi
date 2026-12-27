<p align="center"><a href="https://github.com/Samped/kleidi"><img src="https://raw.githubusercontent.com/Samped/kleidi/main/site/logo-light.svg" alt="Kleidi" width="260"></a></p>

# @kleidi/encoding

**The exact bytes that Kleidi signs.**

[Kleidi](https://www.npmjs.com/package/kleidi) is a quantum-resistant wallet for AI agents on Stellar. This package builds the messages that its keys sign, matching the smart contract byte for byte. It also has a Stellar RPC client that waits and retries when a server is busy.

Most people do not install this package directly. Start with [`kleidi`](https://www.npmjs.com/package/kleidi) and [`@kleidi/sdk`](https://www.npmjs.com/package/@kleidi/sdk), which include it. To check signatures yourself, read the [encoding specification](https://github.com/Samped/kleidi/blob/main/ENCODING.md).

[How it works](https://github.com/Samped/kleidi/blob/main/docs/how-it-works.md) · [Source code](https://github.com/Samped/kleidi/tree/main/packages/encoding)

## Status

Version 0.1 is a testnet preview. It has not been independently audited and refuses to run on mainnet, so use it with test money only. See [Security](https://github.com/Samped/kleidi/blob/main/SECURITY.md).

## License

MIT
