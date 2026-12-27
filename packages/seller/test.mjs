/** Offline checks for the paywall, using a local wallet and a real HTTP server. */
import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { Keypair } from "@stellar/stellar-sdk";
import { LocalKleidi } from "../sdk/src/index.ts";
import { LocalNetwork, claimMessage, resolveNetwork, xlm } from "../shared/src/index.ts";
import { createPaywall, requirePayment, withPayment } from "./src/index.ts";

assert.equal(xlm("0.1"), 1_000_000n);
assert.equal(xlm("12"), 120_000_000n);
assert.throws(() => xlm("1.12345678"));
assert.throws(() => xlm("-1"));
assert.throws(() => resolveNetwork({ network: "mainnet" }), /not audited/);
assert.throws(() => resolveNetwork({ network: "constructor" }), /unknown network/);

const network = new LocalNetwork();
const price = xlm("0.1");
const options = { price, recipient: "shop", network };
const wallet = new LocalKleidi({ network, recipients: ["shop"], maxPayment: xlm("1"), dailyLimit: xlm("1.2") });

// Middleware and wallet.fetch over HTTP.
const middleware = requirePayment(options);
let served = 0;
const server = createServer((req, res) =>
  middleware(req, res, (err) => {
    served += 1;
    res.writeHead(err ? 500 : 200).end(err ? String(err) : `paid by ${req.payment.payer.length}`);
  }),
);
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${server.address().port}/data?x=1`;
assert.equal((await fetch(url)).status, 402);
assert.equal(served, 0);
await assert.rejects(wallet.fetch(url, { maxPrice: price - 1n }), { code: "PRICE_TOO_HIGH" });
await assert.rejects(wallet.fetch(url, { maxPrice: price, recipient: "other" }), { code: "RECIPIENT_NOT_ALLOWED" });
assert.equal((await wallet.status()).lane0_step, 0n);
const paid = await wallet.fetch(url, { maxPrice: price });
assert.equal(await paid.text(), "paid by 56");
assert.equal((await wallet.status()).lane0_step, 1n);
server.close();

// Request/Response wrapper.
const route = withPayment(options, (_request, payment) => Response.json({ amount: payment.amount.toString() }));
assert.equal((await route(new Request("http://shop.test/a"))).status, 402);

// Attacks on one paywall.
const paywall = createPaywall(options);
const buyer = Keypair.random();
const ask = async (resource = "GET /a") => (await paywall.check({ resource, header: () => null })).body.challenge;
const transfer = { token: "LOCAL", from: "vault", to: "shop", amount: price };
const claim = (challenge, hash, { signer = buyer, resource = "GET /a", wall = paywall } = {}) => {
  const headers = {
    "x-kleidi-challenge": challenge,
    "x-kleidi-transaction": hash,
    "x-kleidi-signature": Buffer.from(signer.sign(claimMessage(challenge, hash))).toString("base64"),
  };
  return wall.check({ resource, header: (name) => headers[name] });
};
const refused = async (promise, pattern) => {
  const result = await promise;
  assert.equal(result.ok, false);
  assert.match(result.body.error, pattern);
};
const pay = (over = {}) => network.record(buyer.publicKey(), { ...transfer, ...over });

const challenge = await ask();
await refused(claim(challenge, "ab".repeat(32)), /payment is missing/);
await refused(claim(challenge, pay({ amount: price - 1n })), /does not pay/);
await refused(claim(challenge, pay({ to: "someone" })), /does not pay/);
await refused(claim(challenge, pay({ token: "FAKE" })), /does not pay/);
// Someone who copies the public transaction hash cannot claim it.
const hash = pay();
await refused(claim(await ask(), hash, { signer: Keypair.random() }), /not signed by the payer/);
// A challenge works only for its own resource, price, and paywall, and cannot be edited.
await refused(claim(challenge, hash, { resource: "GET /expensive" }), /not issued/);
await refused(claim(challenge, hash, { wall: createPaywall(options) }), /not issued/);
await refused(claim(`${challenge.slice(0, 5)}A${challenge.slice(6)}`, hash), /not issued/);
await refused(claim("junk", hash), /not issued/);
// Only one of many simultaneous claims wins.
const results = await Promise.all(Array.from({ length: 5 }, () => claim(challenge, hash)));
assert.equal(results.filter((item) => item.ok).length, 1);
assert.equal(results.filter((item) => item.status === 409).length, 4);
await refused(claim(await ask(), hash), /already used/);

// Payments made before the challenge, and late claims, are refused.
const old = pay();
const realNow = Date.now;
Date.now = () => realNow() + 60_000;
const later = await ask();
await refused(claim(later, old), /older than the challenge/);
const inTime = pay();
const inTimeToo = pay();
Date.now = () => realNow() + 60_000 + 700_000;
await refused(claim(later, pay()), /after the challenge expired/);
// Someone who paid in time can still collect after an outage, but not forever.
assert.equal((await claim(later, inTime)).ok, true);
Date.now = () => realNow() + 60_000 + 700_000 + 86_400_000;
await refused(claim(later, inTimeToo), /expired/);
Date.now = realNow;

assert.throws(() => createPaywall({ ...options, secret: "s" }), /together/);
assert.throws(() => createPaywall({ ...options, price: 0n }), /more than zero/);

// A paid purchase is never lost to a seller that is down, and never paid for twice.
{
  const net = new LocalNetwork();
  const buyerWallet = new LocalKleidi({ network: net, recipients: ["shop"] });
  let offline = 0; // How many paid requests fail before the paywall works again.
  let how;
  let handlerFails = false;
  let attempts = 0;
  const lookup = net.lookup;
  net.lookup = async (hash) => {
    attempts += 1;
    if (offline-- > 0) {
      if (how === "missing") return { status: "missing" };
      throw new Error("the Stellar server is down");
    }
    return lookup(hash);
  };
  const gate = requirePayment({ price, recipient: "shop", network: net });
  const shop = createServer((req, res) => {
    if (how === "drop" && req.headers["x-kleidi-transaction"] && offline-- > 0) {
      attempts += 1;
      return req.socket.destroy();
    }
    gate(req, res, (err) => res.writeHead(err || handlerFails ? 500 : 200).end(err ? "down" : handlerFails ? "bug" : "goods"));
  });
  await new Promise((resolve) => shop.listen(0, "127.0.0.1", resolve));
  const at = `http://127.0.0.1:${shop.address().port}`;
  const steps = async () => Number((await buyerWallet.status()).lane0_step);
  const buy = (path, requestId) => buyerWallet.fetch(at + path, { maxPrice: price, requestId });

  // A short outage: the same call delivers.
  for (how of ["error", "missing", "drop"]) {
    offline = 2;
    const before = await steps();
    assert.equal(await (await buy("/a")).text(), "goods", how);
    assert.equal(await steps(), before + 1);
  }

  // A long outage: the error says how to continue, and the next call collects without paying.
  for (const id of ["mine", undefined]) {
    how = "error";
    offline = 100;
    const before = await steps();
    const err = await buy("/a", id).catch((e) => e);
    assert.equal(err.code, "NOT_DELIVERED");
    assert.match(err.message, new RegExp(`paid in [0-9a-f]{64}.*${err.requestId}`));
    if (id) assert.equal(err.requestId, id);
    offline = 0;
    await assert.rejects(buy("/other", err.requestId), { code: "ALREADY_PAID" });
    assert.equal(await (await buy("/a", err.requestId)).text(), "goods");
    assert.equal(await steps(), before + 1);
    // Collected once. The same id neither pays nor delivers again.
    await assert.rejects(buy("/a", err.requestId), { code: "PAYMENT_NOT_ACCEPTED", message: /already used/ });
    assert.equal(await steps(), before + 1);
  }

  // The seller's own handler fails after using the payment: pass that on, and do not hammer it.
  handlerFails = true;
  attempts = 0;
  const broken = await buy("/a");
  assert.deepEqual([broken.status, await broken.text(), attempts], [500, "bug", 1]);
  shop.close();
}

// The local wallet follows the vault's rules.
await assert.rejects(wallet.pay({ to: "stranger", amount: 1n }), { code: "RECIPIENT_NOT_ALLOWED" });
await assert.rejects(wallet.pay({ to: "shop", amount: xlm("1.1") }), { code: "LIMIT_EXCEEDED" });
await wallet.pay({ to: "shop", amount: xlm("1"), requestId: "one" });
await assert.rejects(wallet.pay({ to: "shop", amount: 1n, requestId: "one" }), { code: "ALREADY_PAID" });
await assert.rejects(wallet.pay({ to: "shop", amount: xlm("0.2") }), { code: "DAILY_LIMIT_EXCEEDED" });
wallet.setFrozen(true);
const frozen = await wallet.pay({ to: "shop", amount: 1n }).catch((err) => err);
assert.equal(frozen.code, "FROZEN");
assert.match(frozen.hint, /unfreeze/);
assert.equal((await wallet.receipt("one")).status, "confirmed");

console.log("seller and local wallet checks ok");
process.exit(0);
