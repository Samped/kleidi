#!/usr/bin/env node
/**
 * A paid API. It needs only the address to be paid: no signer token and no buyer keys.
 * Run it, then: npm run cli -- fetch http://127.0.0.1:8790/data 1000000
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { requirePayment, xlm } from "../../packages/seller/src/index.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
// The demo pays itself: use RECIPIENT, or the address the demo wallet may pay.
const recipient =
  process.env.RECIPIENT ??
  JSON.parse(readFileSync(join(root, ".secrets", "wallet.json"), "utf8")).recipient;
const paywall = requirePayment({ price: xlm("0.1"), recipient });

createServer((req, res) => {
  if (req.url !== "/data") {
    res.writeHead(404).end("not found");
    return;
  }
  paywall(req, res, (err) => {
    res.writeHead(err ? 500 : 200, { "content-type": "application/json" });
    if (err) console.error(err);
    res.end(JSON.stringify(err ? { error: "could not check the payment" } : { data: "paid test payload" }));
  });
}).listen(8790, "127.0.0.1", () => {
  console.error("paid API listening on 127.0.0.1:8790");
});
