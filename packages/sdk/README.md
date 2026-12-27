# @kleidi/sdk

Pay from a Kleidi vault. Create one first with `npx kleidi init`.

```js
import { Kleidi, xlm } from "@kleidi/sdk";

const wallet = await Kleidi.load();
await wallet.pay({ to: "G...", amount: xlm("0.1"), requestId: "order-1001" });
const response = await wallet.fetch("https://api.example.com/data", { maxPrice: xlm("0.1") });
```

Reuse a `requestId` when you retry, so nothing is paid twice. Errors have a `code` and a `hint`. Use `LocalKleidi` for tests without a network.

Testnet only. Not audited.
