# @kleidi/seller

Charge for an API route. The server needs only the address to be paid.

```js
import { requirePayment, xlm } from "@kleidi/seller";

app.get("/data", requirePayment({ price: xlm("0.1"), recipient: "G..." }), handler);
```

Use `withPayment` for handlers that take a `Request`. Set `secret` and `store` together if you run several servers or need payments to survive a restart.

Testnet only. Not audited.
