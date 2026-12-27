/** Offline checks for x402 payments, with a pretend facilitator and Stellar server. */
import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import {
  Account, Address, Asset, Keypair, Networks, Operation, TransactionBuilder, authorizeEntry, nativeToScVal, xdr,
} from "@stellar/stellar-sdk";
import { createPaywall } from "./src/index.ts";
import { createX402, encodeHeader, requirementsFor } from "./src/x402.ts";

const passphrase = Networks.TESTNET;
const token = Asset.native().contractId(passphrase);
const recipient = Keypair.random().publicKey();
const terms = { price: 50n, recipient, token, network: "testnet", ttlSeconds: 600 };
const offer = requirementsFor(terms);
const buyer = Keypair.random();

const address = (value) => Address.fromString(value).toScVal();
/** A signed transfer, as an x402 wallet makes it. */
async function sign({ to = recipient, amount = 50n, contract = token, signer = buyer } = {}) {
  const args = [address(signer.publicKey()), address(to), nativeToScVal(amount, { type: "i128" })];
  const invocation = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(contract).toScAddress(),
        functionName: "transfer",
        args,
      }),
    ),
    subInvocations: [],
  });
  const entry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: Address.fromString(signer.publicKey()).toScAddress(),
        nonce: BigInt(Math.floor(Math.random() * 1e15)),
        signatureExpirationLedger: 0,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: invocation,
  });
  const auth = [await authorizeEntry(entry, signer, 200, passphrase)];
  return new TransactionBuilder(new Account(buyer.publicKey(), "0"), { fee: "100", networkPassphrase: passphrase })
    .addOperation(Operation.invokeContractFunction({ contract, function: "transfer", args, auth }))
    .setTimeout(60)
    .build();
}
const header = (tx, accepted = offer, x402Version = 2) =>
  encodeHeader({ x402Version, accepted, payload: { transaction: tx.toXDR() } });

// A pretend ledger.
let latest = 100;
const ledger = new Map();
const land = (hash, tx, over = {}) => {
  latest += 1;
  ledger.set(hash, { tx, ledger: latest, from: buyer.publicKey(), to: recipient, amount: 50n, token, ...over });
};
const server = {
  getLatestLedger: async () => ({ sequence: latest }),
  getEvents: async () => ({ events: [...ledger.keys()].map((txHash) => ({ txHash })) }),
  getTransaction: async (hash) => {
    const item = ledger.get(hash);
    if (!item) return { status: "NOT_FOUND" };
    const event = {
      contractId: { value: Address.fromString(item.token).toBuffer() },
      body: {
        v0: {
          topics: [nativeToScVal("transfer", { type: "symbol" }), address(item.from), address(item.to)],
          data: nativeToScVal(item.amount, { type: "i128" }),
        },
      },
    };
    return {
      status: "SUCCESS",
      ledger: item.ledger,
      envelopeXdr: xdr.TransactionEnvelope.fromXDR(item.tx.toXDR(), "base64"),
      events: { contractEventsXdr: [[event]] },
    };
  },
};

// A pretend facilitator. Each request takes the next answer.
let answers = [];
let settles = 0;
let lastRequest;
const facilitator = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk)).on("end", () => {
    settles += 1;
    lastRequest = { url: req.url, key: req.headers.authorization, body: JSON.parse(body) };
    const answer = answers.shift()();
    if (answer === "drop") return req.socket.destroy();
    if (typeof answer === "string") return res.writeHead(504).end(answer);
    res.end(JSON.stringify(answer));
  });
});
await new Promise((resolve) => facilitator.listen(0, "127.0.0.1", resolve));
const facilitatorUrl = `http://127.0.0.1:${facilitator.address().port}/`;
const timing = { resendMs: [1, 1], lookMs: [0, 1] };
const collect = createX402(server, passphrase, terms, { facilitatorUrl, headers: { authorization: "key" } }, timing);
const quiet = console.error;
console.error = () => {};
const run = async (value, ...next) => {
  answers = next;
  settles = 0;
  return collect(value);
};
const hashOf = (byte) => byte.repeat(32);
const settled = (hash) => ({ success: true, transaction: hash });

// Paid.
const good = await sign();
const paid = await run(header(good), () => (land(hashOf("01"), good), settled(hashOf("01"))));
assert.deepEqual(paid, { ok: true, txHash: hashOf("01"), payer: buyer.publicKey(), amount: 50n });
assert.equal(lastRequest.url, "/settle");
assert.equal(lastRequest.key, "key");
assert.deepEqual(lastRequest.body.paymentRequirements, offer);

// Refused before the facilitator is asked.
const bad = async (value, pattern) => {
  const outcome = await run(value);
  assert.equal(outcome.ok, false);
  assert.match(outcome.reason, pattern);
  assert.equal(settles, 0);
};
await bad("junk", /not valid/);
await bad(header(good, offer, 1), /version 2/);
await bad(header(good, { ...offer, amount: "1" }), /offer: amount/);
await bad(header(good, { ...offer, payTo: buyer.publicKey() }), /offer: payTo/);
await bad(header(good, { ...offer, network: "stellar:pubnet" }), /offer: network/);
await bad(header(await sign({ amount: 1n })), /not a signed transfer/);
await bad(header(await sign({ to: buyer.publicKey() })), /not a signed transfer/);
await bad(header(await sign({ contract: Asset.native().contractId("other") })), /not a signed transfer/);

// Someone copies a finished payment from the public ledger. The facilitator may even call it a success.
for (const answer of [settled(hashOf("01")), "timeout", { success: false, errorReason: "unexpected_settle_error" }]) {
  assert.equal((await run(header(good), () => answer)).ok, false);
}

// A facilitator that lies: no transaction, or one that is a different payment.
const other = await sign();
assert.equal((await run(header(other), () => settled(hashOf("99")))).ok, false);
const elsewhere = () => (land(hashOf("02"), good), settled(hashOf("02")));
assert.equal((await run(header(other), elsewhere)).ok, false);
const short = () => (land(hashOf("03"), other, { amount: 1n }), settled(hashOf("03")));
assert.equal((await run(header(other), short)).ok, false);

// The facilitator times out after sending. The payment is found on chain.
const lost = await sign();
assert.equal((await run(header(lost), () => (land(hashOf("04"), lost), "<html>504"))).txHash, hashOf("04"));
const dropped = await sign();
assert.equal((await run(header(dropped), () => (land(hashOf("05"), dropped), "drop"))).txHash, hashOf("05"));

// A busy facilitator is asked again. A clear refusal is not.
const busy = { success: false, transaction: "", errorReason: "settle_exact_stellar_transaction_submission_failed" };
const queued = await sign();
const second = await run(header(queued), () => busy, () => (land(hashOf("06"), queued), settled(hashOf("06"))));
assert.equal(second.ok, true);
assert.equal(settles, 2);
const refused = await run(header(await sign()), () => ({ success: false, errorReason: "no_funds" }));
assert.deepEqual([refused.ok, refused.reason, settles], [false, "no_funds", 1]);
facilitator.close();
console.error = quiet;

// The offer is sent in the header, next to the Kleidi challenge.
const ask = (over) =>
  createPaywall({ price: 50n, recipient, ...over }).check({ resource: "GET /a", header: () => null });
const both = await ask();
assert.ok(both.body.challenge);
const sent = JSON.parse(Buffer.from(both.headers["PAYMENT-REQUIRED"], "base64").toString("utf8"));
assert.equal(sent.x402Version, 2);
assert.equal(sent.resource.url, "/a");
assert.deepEqual(sent.accepts, [offer]);
assert.deepEqual((await ask({ x402: false })).headers, {});
assert.deepEqual((await ask({ network: "standalone" })).headers, {});
assert.throws(() => createPaywall({ price: 1n, recipient, network: "standalone", x402: {} }), /facilitatorUrl/);
console.log("seller x402 checks ok");
process.exit(0);
