#!/usr/bin/env node
/**
 * Test paid API. A request without payment gets 402. A caller that already
 * paid the vault recipient can present the receipt requestId.
 */
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Kleidi } from "../../packages/sdk/src/index.ts";
import { consumeReceipt, receiptPays } from "../../packages/shared/src/index.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const state = JSON.parse(readFileSync(join(root, ".secrets", "wallet.json"), "utf8"));
const wallet = await Kleidi.create({
  vaultAddress: state.vaultAddress,
  token: state.token,
  signerUrl: "http://127.0.0.1:8787",
  signerToken: readFileSync(join(root, ".secrets", "signer.token"), "utf8").trim(),
  feePayerSecret: readFileSync(join(root, ".secrets", "fee-payer.secret"), "utf8").trim(),
  recipients: state.recipients ?? [state.recipient],
  poolAddress: state.poolAddress,
  passportAddress: state.passportAddress,
});

const PRICE = 1000000n;

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (url.pathname !== "/data") {
    res.writeHead(404);
    res.end("not found");
    return;
  }
  const requestId = req.headers["x-request-id"];
  if (!requestId) {
    res.writeHead(402, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        error: "payment required",
        amount: PRICE.toString(),
        recipient: state.recipient,
        network: "stellar:testnet",
      }),
    );
    return;
  }
  const receipt = await wallet.receipt(String(requestId));
  if (!receiptPays(receipt, state.recipient, PRICE)) {
    res.writeHead(402, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "payment not confirmed" }));
    return;
  }
  if (!consumeReceipt(join(root, ".secrets", "paid-api"), String(requestId))) {
    res.writeHead(409, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "receipt already used" }));
    return;
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ data: "paid test payload", receipt }));
}).listen(8790, "127.0.0.1", () => {
  console.error("paid API listening on 127.0.0.1:8790");
});
