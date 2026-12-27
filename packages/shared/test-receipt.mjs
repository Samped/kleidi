import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { consumeReceipt, receiptPays } from "./src/index.ts";

const recipient = "GBK7SNST2SCLXQBDRYFPK5X6XCOO23VUA4OIFZKQ4E765MG5L62SPNU2";
const price = 1000000n;

assert.equal(
  receiptPays(
    {
      status: "confirmed",
      to: recipient,
      amount: "1000000",
      quotedPrice: "1000000",
      txHash: "abc",
      chainVerified: true,
    },
    recipient,
    price,
  ),
  true,
);
assert.equal(
  receiptPays(
    { status: "confirmed", to: recipient, amount: "1", quotedPrice: "1" },
    recipient,
    price,
  ),
  false,
);
assert.equal(
  receiptPays(
    { status: "confirmed", to: recipient, amount: "1000000", quotedPrice: "1" },
    recipient,
    price,
  ),
  false,
);
assert.equal(
  receiptPays({ status: "pending", to: recipient, amount: "1000000" }, recipient, price),
  false,
);
assert.equal(
  receiptPays(
    { status: "confirmed", to: recipient, amount: "1000000", quotedPrice: "1000000" },
    recipient,
    price,
  ),
  false,
);
assert.equal(
  receiptPays({ status: "confirmed", to: "GOTHER", amount: "1000000" }, recipient, price),
  false,
);

const consumeDir = mkdtempSync(join(tmpdir(), "kleidi-receipts-"));
assert.equal(consumeReceipt(consumeDir, "paid-1"), true);
assert.equal(consumeReceipt(consumeDir, "paid-1"), false);
assert.equal(consumeReceipt(consumeDir, "paid-2"), true);

console.log("receipt payment checks ok");
