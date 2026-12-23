import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KleidiSigner } from "./src/index.ts";

const dir = mkdtempSync(join(tmpdir(), "kleidi-signer-"));
const signer = new KleidiSigner({
  dataDir: dir,
  token: "test-token",
  networkPassphrase: "Test SDF Network ; September 2015",
  vaultAddress: "CDXKUISV5VMUH552IVGMVORKHSFIVJWVW3N556LNKWJUWQQCQLZ5OZSN",
});

const first = signer.signPayment({
  requestId: "r1",
  laneId: 0,
  step: 0,
  signaturePayloadHex: "11".repeat(32),
  token: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
  to: "GBK7SNST2SCLXQBDRYFPK5X6XCOO23VUA4OIFZKQ4E765MG5L62SPNU2",
  amount: "1000000",
});
assert.equal(first.publicKeyHex.length, 1952 * 2);
assert.equal(signer.pending(0)?.requestId, "r1");

assert.throws(
  () =>
    signer.signPayment({
      requestId: "r2",
      laneId: 0,
      step: 0,
      signaturePayloadHex: "11".repeat(32),
      token: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
      to: "GBK7SNST2SCLXQBDRYFPK5X6XCOO23VUA4OIFZKQ4E765MG5L62SPNU2",
      amount: "1000000",
    }),
  /pending/,
);

const lane1 = signer.signPayment({
  requestId: "lane1",
  laneId: 1,
  step: 0,
  signaturePayloadHex: "22".repeat(32),
  token: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
  to: "GBK7SNST2SCLXQBDRYFPK5X6XCOO23VUA4OIFZKQ4E765MG5L62SPNU2",
  amount: "1000000",
});
assert.equal(lane1.laneId, 1);

signer.mark("r1", "confirmed", "abc");
assert.equal(signer.records().r1.status, "confirmed");
assert.equal(signer.records().r1.requestHash.length, 64);
assert.throws(
  () =>
    signer.signPayment({
      requestId: "r1",
      laneId: 0,
      step: 1,
      signaturePayloadHex: "11".repeat(32),
      token: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
      to: "GBK7SNST2SCLXQBDRYFPK5X6XCOO23VUA4OIFZKQ4E765MG5L62SPNU2",
      amount: "1000000",
    }),
  /already paid/,
);

console.log("signer unit tests ok");
