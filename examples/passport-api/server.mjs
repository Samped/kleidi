#!/usr/bin/env node
/**
 * Paid API that requires a verified-business passport, then a Kleidi payment.
 * The passport proof is bound to this provider and the request id.
 * Payment still uses the vault ML-DSA signature.
 */
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Kleidi } from "../../packages/sdk/src/index.ts";
import { verifyPassport, verifyPassportOnChain } from "../../packages/passport/src/index.ts";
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
const PROVIDER = "passport-api";
const POLICY = "verified-business";

function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/data") {
      json(res, 404, { error: "not found" });
      return;
    }
    const requestId = String(req.headers["x-request-id"] ?? "");
    if (!requestId) {
      json(res, 401, {
        error: "passport required",
        policy: POLICY,
        provider: PROVIDER,
        requestId: `pass-${Date.now()}`,
      });
      return;
    }
    const raw = req.headers["x-kleidi-passport"];
    if (!raw) {
      json(res, 401, {
        error: "passport required",
        policy: POLICY,
        provider: PROVIDER,
        requestId,
      });
      return;
    }
    let passport;
    try {
      passport = JSON.parse(Buffer.from(String(raw), "base64url").toString("utf8"));
      await verifyPassport(passport, {
        policy: POLICY,
        provider: PROVIDER,
        requestId,
        consumeNullifier: false,
      });
    } catch (err) {
      json(res, 403, { error: "passport refused", message: String(err.message ?? err) });
      return;
    }
    const receipt = await wallet.receipt(requestId);
    if (!receiptPays(receipt, state.recipient, PRICE)) {
      json(res, 402, {
        error: "payment required",
        amount: PRICE.toString(),
        recipient: state.recipient,
        network: "stellar:testnet",
        requestId,
      });
      return;
    }
    if (!state.passportAddress) {
      json(res, 500, { error: "passport contract is not deployed" });
      return;
    }
    const onChain = await verifyPassportOnChain({
      passportAddress: state.passportAddress,
      feePayerSecret: readFileSync(join(root, ".secrets", "fee-payer.secret"), "utf8").trim(),
      passport,
    });
    await verifyPassport(passport, {
      policy: POLICY,
      provider: PROVIDER,
      requestId,
      consumeNullifier: true,
    });
    if (!consumeReceipt(join(root, ".secrets", "passport-api"), requestId)) {
      json(res, 409, { error: "receipt already used" });
      return;
    }
    json(res, 200, {
      data: "verified business payload",
      passport: { policy: POLICY, provider: PROVIDER, requestId, onChain: onChain.hash || "already-consumed" },
      receipt,
    });
    return;
  } catch (err) {
    json(res, 500, { error: String(err.message ?? err) });
  }
}).listen(8791, "127.0.0.1", () => {
  console.error("passport API listening on 127.0.0.1:8791");
});
