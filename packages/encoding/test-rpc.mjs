import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Account, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { openRpc } from "@kleidi/encoding";

let plan = [];
let calls = 0;
const http = createServer((req, res) => {
  req.resume().on("end", () => {
    calls++;
    const step = plan.shift();
    if (step === "drop") return req.socket.destroy();
    res.statusCode = step.status ?? 200;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, ...step.body }));
  });
});
await new Promise((r) => http.listen(0, "127.0.0.1", r));
const server = openRpc({ rpcUrl: `http://127.0.0.1:${http.address().port}`, allowHttp: true });
const busy = { body: { error: { code: -32004, message: "preflight queue full; retry later" } } };
const healthy = { body: { result: { status: "healthy" } } };
const run = async (steps, fn) => {
  plan = steps;
  calls = 0;
  return fn();
};
const kp = Keypair.random();
const tx = new TransactionBuilder(new Account(kp.publicKey(), "1"), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.bumpSequence({ bumpTo: "5" })).setTimeout(60).build();
tx.sign(kp);
const pending = { body: { result: { status: "PENDING", hash: "aa", latestLedger: 1, latestLedgerCloseTime: "1" } } };

await run([busy, busy, healthy], () => server.getHealth());
assert.equal(calls, 3, "busy reads are retried");
await run(["drop", { status: 503, body: {} }, healthy], () => server.getHealth());
assert.equal(calls, 3, "dropped reads are retried");
await run([{ body: { error: { code: -32602, message: "invalid params" } } }], () =>
  assert.rejects(server.getHealth(), (e) => e.code === -32602));
assert.equal(calls, 1, "real errors are not retried");
await run([busy, pending], () => server.sendTransaction(tx));
assert.equal(calls, 2, "a refused send is retried");
await run(["drop"], () => assert.rejects(server.sendTransaction(tx)));
assert.equal(calls, 1, "a send with an unknown outcome is not repeated");
await run([{ status: 503, body: {} }], () => assert.rejects(server.sendTransaction(tx)));
assert.equal(calls, 1, "a gateway error on a send is not repeated");
const down = { status: 503, body: {} };
await run(Array(6).fill(down), () =>
  assert.rejects(server.getAccount(kp.publicKey()), (e) => e.code === "RPC_UNAVAILABLE" && /503|not answering/.test(e.message)));
const none = { body: { result: { entries: [], latestLedger: 1 } } };
await run([none, none], () => assert.rejects(server.getAccount(kp.publicKey()), /Account not found/));
http.close();
console.log("rpc retry tests passed");
