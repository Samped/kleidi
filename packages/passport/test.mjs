import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  artifactsReady,
  issuePassport,
  provePassport,
  revokePassport,
  verifyPassport,
} from "./src/index.ts";

if (!artifactsReady()) {
  throw new Error("run npm run setup:passport first");
}

const stamp = Date.now();
await issuePassport({ agentId: `approved-${stamp}`, policy: "verified-business", ttlSeconds: 600 });
await issuePassport({ agentId: `other-${stamp}`, policy: "verified-business", ttlSeconds: 600 });

const requestId = `req-${stamp}`;
const proof = await provePassport({
  agentId: `approved-${stamp}`,
  policy: "verified-business",
  provider: "paid-api",
  requestId,
});
const verified = await verifyPassport(proof, {
  policy: "verified-business",
  provider: "paid-api",
  requestId,
});
assert.equal(verified.ok, true);

await assert.rejects(
  () =>
    verifyPassport(proof, {
      policy: "verified-business",
      provider: "paid-api",
      requestId,
    }),
  /already used/,
);

const otherReq = `req-b-${stamp}`;
const rebound = await provePassport({
  agentId: `approved-${stamp}`,
  policy: "verified-business",
  provider: "paid-api",
  requestId: otherReq,
});
await assert.rejects(
  () =>
    verifyPassport(rebound, {
      policy: "verified-business",
      provider: "other-provider",
      requestId: otherReq,
    }),
  /provider mismatch/,
);

await revokePassport(`approved-${stamp}`);
await assert.rejects(
  () =>
    provePassport({
      agentId: `approved-${stamp}`,
      policy: "verified-business",
      provider: "paid-api",
      requestId: `req-c-${stamp}`,
    }),
  /not approved/,
);

await assert.rejects(
  () =>
    provePassport({
      agentId: `missing-${stamp}`,
      policy: "verified-business",
      provider: "paid-api",
      requestId: `req-d-${stamp}`,
    }),
  /not approved/,
);

await issuePassport({
  agentId: `expired-${stamp}`,
  policy: "verified-business",
  ttlSeconds: -30,
});
await assert.rejects(
  () =>
    provePassport({
      agentId: `expired-${stamp}`,
      policy: "verified-business",
      provider: "paid-api",
      requestId: `req-e-${stamp}`,
    }),
);

console.log("passport tests ok");
process.exit(0);
