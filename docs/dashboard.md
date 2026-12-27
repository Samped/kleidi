# Dashboard

See your wallet, make test payments, and copy code that already has your details in it.

```bash
npx kleidi ui
```

Open the link it prints. In a clone of this repository, use `npm run ui`.

No wallet yet? The dashboard starts with a demo wallet, so you can look around without keys or internet. Once you run `init`, it switches to the real one. To see the demo when you already have a wallet, use `npx kleidi ui --demo`.

| Page | What it does |
| --- | --- |
| Wallet | Balance, money spent in the last 24 hours, payments, and lanes. The big key is drawn from the fingerprint of the one-time key that signs next. It changes after every payment, which we call the Enigma principle |
| Try it | Pays an address or buys from an API, and writes the same thing as code |
| Connect | Setup for AI agents, Node.js, sellers, and unit tests |
| Rules | Edits limits and approved addresses, then gives you the command to run |

## Keep the link private

The link contains a key that lasts until you stop the dashboard. Whoever has it, and can reach your computer, can pay approved addresses within your limits.

The dashboard cannot change rules, freeze the vault, or recover keys. Those need the owner or guardian keys, so it shows the command and you run it yourself.

It answers only on your own computer and loads nothing from other sites.

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `--port <port>` | 4747 | Port to use |
| `--demo` | off | Use the demo wallet even if you have a real one |

Payments made before the signer recorded times show "Earlier". Restart an older signer to get times for new ones.
