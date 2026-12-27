# Test without a network

`LocalKleidi` is a pretend wallet. It has the same `status`, `check`, `pay`, `receipt`, and `fetch` methods, and needs no signer, vault, or internet.

```js
import { LocalKleidi, xlm } from "@kleidi/sdk";

const wallet = new LocalKleidi({ recipients: ["shop"], maxPayment: xlm("1") });

await wallet.pay({ to: "shop", amount: xlm("0.5"), requestId: "a" }); // works
await wallet.pay({ to: "stranger", amount: xlm("0.5") }); // throws RECIPIENT_NOT_ALLOWED
```

Use `wallet.setFrozen(true)` to see how your agent copes with a frozen vault.

## Test a buyer and a seller together

Give both sides the same `LocalNetwork`:

```js
import { createServer } from "node:http";
import { LocalKleidi, LocalNetwork, xlm } from "@kleidi/sdk";
import { requirePayment } from "@kleidi/seller";

const network = new LocalNetwork();
const wallet = new LocalKleidi({ recipients: ["shop"], network });
const paywall = requirePayment({ price: xlm("0.1"), recipient: "shop", network });

const server = createServer((req, res) => paywall(req, res, () => res.end("paid content")));
await new Promise((resolve) => server.listen(3000, resolve));

const response = await wallet.fetch("http://localhost:3000/", { maxPrice: xlm("0.1") });
console.log(response.status, await response.text()); // 200 paid content
server.close();
```

## Give an agent a pretend wallet

`KLEIDI_LOCAL` lists the names it may pay:

```bash
KLEIDI_LOCAL=shop,bookstore npx --no kleidi-mcp
```

## What it does not cover

Local mode copies the recipient list, payment limit, daily limit, balance, freeze, and duplicate checks. It does not run the contract, cannot pay x402 sellers, and has no lanes, recovery, private pool, or passport. Its daily limit covers the last 24 hours. Test on testnet before you rely on a change.
