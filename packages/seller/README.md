# @kleidi/seller

Charge for an API route. Kleidi wallets and other x402 wallets on Stellar can pay. The server needs only the address to be paid.

```js
import { requirePayment, usdc } from "@kleidi/seller";

app.get("/data", requirePayment({ price: usdc("0.1"), token: "usdc", recipient: "G..." }), handler);
```

Use `withPayment` for handlers that take a `Request`. x402 payments go through a facilitator, by default the public test service at x402.org. Pass `x402: { facilitatorUrl }` to change it or `x402: false` to turn it off. Set `secret` and `store` together if you run several servers or need payments to survive a restart.

Testnet only. Not audited.
