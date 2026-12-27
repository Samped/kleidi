import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  artifactsReady,
  ensurePassport,
  issuePassport,
  provePassport,
  revokePassport,
  verifyPassport,
} from "./src/index.ts";

if (!artifactsReady()) {
  throw new Error("run npm run setup:passport first");
}

// Never touch the real issuer tree.
process.env.KLEIDI_DATA_DIR = mkdtempSync(join(tmpdir(), "kleidi-passport-"));

const stamp = Date.now();
await issuePassport({ agentId: `approved-${stamp}`, policy: "verified-business", ttlSeconds: 600 });
await issuePassport({ agentId: `other-${stamp}`, policy: "verified-business", ttlSeconds: 600 });

// The commitment identifies the passport, so it must not be public.
const { record } = await issuePassport({ agentId: `hidden-${stamp}`, policy: "verified-business" });
const hidden = await provePassport({
  agentId: `hidden-${stamp}`,
  policy: "verified-business",
  provider: "paid-api",
  requestId: `req-hidden-${stamp}`,
});
assert.equal(hidden.publicSignals.length, 7);
assert.ok(!hidden.publicSignals.includes(record.commitment));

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

const raceId = `req-race-${stamp}`;
const raceProof = await provePassport({
  agentId: `other-${stamp}`,
  policy: "verified-business",
  provider: "paid-api",
  requestId: raceId,
});
const raced = await Promise.allSettled([
  verifyPassport(raceProof, {
    policy: "verified-business",
    provider: "paid-api",
    requestId: raceId,
  }),
  verifyPassport(raceProof, {
    policy: "verified-business",
    provider: "paid-api",
    requestId: raceId,
  }),
]);
assert.equal(raced.filter((item) => item.status === "fulfilled").length, 1);
assert.equal(raced.filter((item) => item.status === "rejected").length, 1);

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

const renewed = await ensurePassport({
  agentId: `expired-${stamp}`,
  policy: "verified-business",
  ttlSeconds: 600,
});
assert.ok(renewed.expiry > Date.now() / 1000);
await provePassport({
  agentId: `expired-${stamp}`,
  policy: "verified-business",
  provider: "paid-api",
  requestId: `req-f-${stamp}`,
});

console.log("passport tests ok");
process.exit(0);
