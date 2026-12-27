import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chainProof, issuePassport, provePassport } from "../packages/passport/src/index.ts";

// Use a throwaway folder so the fixture passport never enters the real issuer tree.
const dir = mkdtempSync(join(tmpdir(), "kleidi-fixture-"));
process.env.KLEIDI_DATA_DIR = dir;
await issuePassport({ agentId: "fixture", policy: "verified-business", ttlSeconds: 3600 });
const passport = await provePassport({
  agentId: "fixture",
  policy: "verified-business",
  provider: "passport-api",
  requestId: "fixture-request",
});
const proof = chainProof(passport.proof);
const [nullifier, expiry, root, policy, provider, request, now] = passport.publicSignals;

const arr = (hex) => hex.match(/../g).map((b) => `0x${b}`).join(", ");
const field = (decimal) => arr(BigInt(decimal).toString(16).padStart(64, "0"));

const rust = `pub const FIXTURE_A: [u8; 64] = [${arr(proof.a)}];
pub const FIXTURE_B: [u8; 128] = [${arr(proof.b)}];
pub const FIXTURE_C: [u8; 64] = [${arr(proof.c)}];
pub const NULLIFIER: [u8; 32] = [${field(nullifier)}];
pub const ROOT: [u8; 32] = [${field(root)}];
pub const POLICY: [u8; 32] = [${field(policy)}];
pub const PROVIDER: [u8; 32] = [${field(provider)}];
pub const REQUEST: [u8; 32] = [${field(request)}];
pub const EXPIRY: u64 = ${expiry};
pub const NOW: u64 = ${now};
`;
writeFileSync(new URL("../contracts/passport/src/fixture.rs", import.meta.url), rust);
rmSync(dir, { recursive: true });
console.log("passport fixture written");
process.exit(0);
