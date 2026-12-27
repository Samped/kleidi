/** Offline checks for payment outcomes. Uses a real signer and a fake Stellar RPC. */
import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair, Networks } from "@stellar/stellar-sdk";
import { startSigner } from "../signer/src/index.ts";
import { mapContractError } from "./src/errors.ts";
import { paidFetch } from "./src/fetch.ts";
import { Kleidi } from "./src/index.ts";
import { chooseOffer } from "./src/x402.ts";

for (const [number, code] of [
  [1, "FROZEN"], [4, "RECIPIENT_NOT_ALLOWED"], [6, "DAILY_LIMIT_EXCEEDED"], [9, "BAD_LANE"],
  [10, "UNKNOWN"], [14, "UNKNOWN"], [16, "LIMIT_EXCEEDED"], [18, "PENDING"],
]) {
  assert.equal(mapContractError(`HostError: Error(Contract, #${number})`).code, code);
}

// Shape of a real testnet rejection: the vault's reason is only in the diagnostic events.
const rejection = mapContractError(
  JSON.stringify({
    events: [
      { event: { body: { v0: { topics: [{ symbol: "error" }, { error: { contract: 4 } }] } } } },
      { event: { body: { v0: { topics: [{ symbol: "error" }, { error: { auth: "invalid_action" } }] } } } },
    ],
    error: "HostError: Error(Auth, InvalidAction)",
  }),
);
assert.equal(rejection.code, "RECIPIENT_NOT_ALLOWED");
assert.ok(rejection.message.length < 200);

const vaultAddress = "CDXKUISV5VMUH552IVGMVORKHSFIVJWVW3N556LNKWJUWQQCQLZ5OZSN";
const token = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const to = "GBK7SNST2SCLXQBDRYFPK5X6XCOO23VUA4OIFZKQ4E765MG5L62SPNU2";
const { server, signer } = startSigner({
  dataDir: mkdtempSync(join(tmpdir(), "kleidi-sdk-")),
  token: "test-token",
  networkPassphrase: Networks.TESTNET,
  vaultAddress,
  port: 18787,
});
if (!server.listening) await new Promise((resolve) => server.once("listening", resolve));

const wallet = await Kleidi.create({
  vaultAddress,
  token,
  signerUrl: "http://127.0.0.1:18787",
  signerToken: "test-token",
  feePayerSecret: Keypair.random().secret(),
});
const chain = { send: "PENDING", status: "NOT_FOUND", latestLedger: 100 };
const lookup = async () => ({ status: chain.status, latestLedger: chain.latestLedger });
wallet.server = {
  sendTransaction: async () => ({ status: chain.send }),
  pollTransaction: lookup,
  getTransaction: lookup,
  getLatestLedger: async () => ({ sequence: chain.latestLedger }),
};
const tx = (byte) => ({ sign() {}, hash: () => Buffer.alloc(32, byte) });
function sign(requestId, step) {
  signer.signPayment({
    requestId, step, laneId: 0, token, to, amount: "5", signaturePayloadHex: "11".repeat(32),
  });
  signer.saveEntry(requestId, "entry", 130);
}
const record = (id) => signer.records()[id];

try {
  // Not confirmed in time: it may still land, so it must stay submitted and hold the lane.
  sign("slow", 0);
  await assert.rejects(wallet.broadcast("slow", tx(1)), { code: "PENDING" });
  assert.equal(record("slow").status, "submitted");
  assert.equal(record("slow").txHash, "01".repeat(32));
  await assert.rejects(wallet.settleLane(0, "slow", record("slow")), /still in flight/);
  await assert.rejects(wallet.settleLane(0, "other", null), /still in flight/);

  // It lands late: a retry reports it as paid instead of paying again.
  chain.status = "SUCCESS";
  await assert.rejects(wallet.settleLane(0, "slow", record("slow")), { code: "ALREADY_PAID" });
  assert.equal(record("slow").status, "confirmed");

  // It never lands: once expired, the lane is released and the same step can be signed again.
  chain.status = "NOT_FOUND";
  sign("lost", 1);
  await assert.rejects(wallet.broadcast("lost", tx(2)), { code: "PENDING" });
  chain.latestLedger = 131;
  await wallet.settleLane(0, "lost", record("lost"));
  assert.equal(record("lost").status, "failed");
  sign("lost", 1);

  // Definite results.
  chain.status = "FAILED";
  await assert.rejects(wallet.broadcast("lost", tx(3)));
  assert.equal(record("lost").status, "failed");
  sign("lost", 1);
  chain.send = "ERROR";
  await assert.rejects(wallet.broadcast("lost", tx(4)), /send failed/);
  assert.equal(record("lost").status, "failed");
  sign("lost", 1);
  chain.send = "PENDING";
  chain.status = "SUCCESS";
  assert.equal(await wallet.broadcast("lost", tx(5)), "05".repeat(32));
  assert.equal(record("lost").status, "confirmed");
  assert.equal(signer.pending(0), null);

  // Handed to a seller: nobody tells us the hash, so the lane's step and the chain decide.
  const handOver = (requestId, step) => {
    signer.signPayment({
      requestId, step, laneId: 0, token, to, amount: "5", signaturePayloadHex: "11".repeat(32), handedOver: "true",
    });
    signer.saveEntry(requestId, "", 130);
  };
  let step = 2;
  let onChain;
  wallet.lane = async () => ({ step });
  wallet.findPayment = async () => onChain;
  chain.latestLedger = 120;
  handOver("x1", 2);
  await assert.rejects(wallet.settleLane(0, "x2", null), { code: "PENDING" });
  assert.equal((await wallet.recoverPending()).results[0].stillInFlight, true);
  await wallet.settleLane(0, "x1", record("x1")); // The same id may be signed again at the same step.

  // Collected without telling us: found on chain, never paid twice.
  step = 3;
  onChain = "0a".repeat(32);
  await assert.rejects(wallet.settleLane(0, "x1", record("x1")), { code: "ALREADY_PAID" });
  assert.equal(record("x1").status, "confirmed");
  assert.equal(record("x1").txHash, onChain);

  // Never collected: released only after it can no longer be taken.
  onChain = undefined;
  handOver("x3", 3);
  chain.latestLedger = 132;
  await assert.rejects(wallet.settleLane(0, "x4", null), { code: "PENDING" });
  chain.latestLedger = 133;
  await wallet.settleLane(0, "x4", null);
  assert.equal(record("x3").status, "failed");

  // The step moved but the payment cannot be found: free the lane, but never pay that id again.
  chain.latestLedger = 120;
  handOver("x5", 3);
  step = 4;
  chain.latestLedger = 140;
  await wallet.settleLane(0, "x6", null);
  assert.throws(() => handOver("x5", 4), { code: "PENDING" });

  // A purchase is remembered by the signer, so it can be collected after a crash.
  const buyAt = (requestId, at) => {
    signer.signPayment({
      requestId, step: at, laneId: 0, token, to, amount: "5", signaturePayloadHex: "11".repeat(32), purchase: "saved",
    });
    signer.saveEntry(requestId, "", 170);
    signer.mark(requestId, "submitted", "0b".repeat(32));
  };
  assert.equal(await wallet.paidPurchase("unknown"), null);
  buyAt("bought", 4);
  chain.status = "NOT_FOUND";
  await assert.rejects(wallet.paidPurchase("bought"), { code: "PENDING" });
  chain.status = "SUCCESS";
  assert.deepEqual(await wallet.paidPurchase("bought"), {
    purchase: "saved", hash: "0b".repeat(32), payer: wallet.feePayer.publicKey(),
  });
  // Never landed: nothing to collect, so the caller gets a fresh offer.
  buyAt("expired", 5);
  chain.status = "NOT_FOUND";
  chain.latestLedger = 171;
  assert.equal(await wallet.paidPurchase("expired"), null);
} finally {
  server.close();
}

// x402: which offers are paid, and what the seller receives.
const offer = {
  scheme: "exact", network: "stellar:testnet", asset: token, amount: "50", payTo: to,
  maxTimeoutSeconds: 60, extra: { areFeesSponsored: true },
};
const terms = (...accepts) => ({ x402Version: 2, resource: { url: "u" }, extensions: { e: 1 }, accepts });
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64");
const decode = (value) => JSON.parse(Buffer.from(value, "base64").toString("utf8"));
const payer = { network: "testnet", token };
const refuses = (accepts, code, opts) =>
  assert.throws(() => chooseOffer(terms(...accepts), payer, { maxPrice: 100n, ...opts }), { code });
refuses([], "PAYMENT_NOT_ACCEPTED");
refuses([{ ...offer, network: "stellar:pubnet" }], "PAYMENT_NOT_ACCEPTED");
refuses([{ ...offer, asset: "other" }], "PAYMENT_NOT_ACCEPTED");
refuses([{ ...offer, scheme: "upto" }], "PAYMENT_NOT_ACCEPTED");
refuses([{ ...offer, extra: {} }], "PAYMENT_NOT_ACCEPTED");
for (const amount of ["0", "-5", "1.5", "1e9", undefined]) refuses([{ ...offer, amount }], "PAYMENT_NOT_ACCEPTED");
refuses([{ ...offer, amount: "101" }], "PRICE_TOO_HIGH");
refuses([offer], "RECIPIENT_NOT_ALLOWED", { recipient: "someone else" });
assert.equal(chooseOffer(terms({ ...offer, amount: "70" }, offer), payer, { maxPrice: 100n }).amount, "50");

let sellerSays;
let received;
const shop = createServer((req, res) => {
  const signature = req.headers["payment-signature"];
  if (!signature) return res.writeHead(402, { "payment-required": encode(terms(offer)) }).end("{}");
  received = decode(signature);
  return sellerSays(req, res);
});
await new Promise((resolve) => shop.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${shop.address().port}/`;
const handed = [];
const buy = (hash) =>
  paidFetch(
    {
      ...payer,
      paidPurchase: async () => null,
      handOver: async (payment, deliver) => {
        handed.push(payment);
        return { ...(await deliver("signed-transaction")), hash };
      },
    },
    url,
    { maxPrice: 100n, requestId: "mine" },
  );
sellerSays = (_req, res) =>
  res.writeHead(200, { "payment-response": encode({ success: true, transaction: "aa" }) }).end("content");
assert.equal(await (await buy("aa")).text(), "content");
assert.deepEqual(handed[0], { to, amount: 50n, requestId: "mine", timeoutSeconds: 60 });
assert.deepEqual(received, {
  x402Version: 2, payload: { transaction: "signed-transaction" }, extensions: { e: 1 }, resource: { url: "u" }, accepted: offer,
});
sellerSays = (_req, res) =>
  res.writeHead(402, { "payment-response": encode({ success: false, errorReason: "no funds" }) }).end("{}");
await assert.rejects(buy(), { code: "PAYMENT_NOT_ACCEPTED", message: /refused the payment: no funds/ });
await assert.rejects(buy("bb"), { code: "PAYMENT_NOT_ACCEPTED", message: /paid in bb/ });
const offered = [];
sellerSays = (req, res) => {
  offered.push(req.headers["payment-signature"]);
  const failed = { success: false, errorReason: "settle_exact_stellar_transaction_submission_failed" };
  return offered.length === 1
    ? res.writeHead(402, { "payment-response": encode(failed) }).end("{}")
    : res.writeHead(200).end("second time");
};
assert.equal(await (await buy("cc")).text(), "second time");
assert.equal(offered[0], offered[1], "the same signature is offered again");
sellerSays = (req) => req.socket.destroy();
await assert.rejects(buy(), { code: "PENDING", message: /mine/ });
shop.close();
console.log("sdk payment outcome and x402 checks ok");
process.exit(0);
