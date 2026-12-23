#!/usr/bin/env node
/**
 * Demo helpers for the agent passport. Never prints passport secrets.
 */
import { ensurePassport, provePassport } from "../packages/passport/src/index.ts";
import { client, loadState } from "./demo-ops.mjs";

const PROVIDER = "passport-api";
const POLICY = "verified-business";
const API = "http://127.0.0.1:8791/data";

export async function ensureDemoPassports() {
  await ensurePassport({
    agentId: "demo-approved",
    policy: POLICY,
    ttlSeconds: 24 * 3600,
  });
}

function encodePassport(passport) {
  return Buffer.from(JSON.stringify(passport), "utf8").toString("base64url");
}

async function fetchApi(headers = {}) {
  const res = await fetch(API, { headers });
  const body = await res.json();
  return { status: res.status, body };
}

export async function approvedAgentGetsData() {
  await ensureDemoPassports();
  const challenge = await fetchApi();
  if (challenge.status !== 401) {
    throw new Error(`expected passport challenge, got ${challenge.status}`);
  }
  const requestId = challenge.body.requestId;
  const wallet = await client();
  const passport = await wallet.prove(POLICY, { provider: PROVIDER, requestId });
  const encoded = encodePassport(passport);
  const unpaid = await fetchApi({
    "x-request-id": requestId,
    "x-kleidi-passport": encoded,
  });
  if (unpaid.status !== 402) {
    throw new Error(`expected payment challenge, got ${unpaid.status}: ${JSON.stringify(unpaid.body)}`);
  }
  const state = loadState();
  const paid = await wallet.pay({
    to: state.recipient,
    amount: BigInt(unpaid.body.amount),
    requestId,
    quotedPrice: BigInt(unpaid.body.amount),
    requestBody: requestId,
  });
  const served = await fetchApi({
    "x-request-id": requestId,
    "x-kleidi-passport": encoded,
  });
  if (served.status !== 200) {
    throw new Error(`expected data, got ${served.status}: ${JSON.stringify(served.body)}`);
  }
  return {
    served: true,
    requestId,
    payment: paid.hash,
    data: served.body.data,
    note: "Passport hid the agent identity. Vault address, amount, and recipient stayed public.",
  };
}

export async function unapprovedAgentRefused() {
  await ensureDemoPassports();
  const challenge = await fetchApi();
  const requestId = challenge.body.requestId;
  try {
    await provePassport({
      agentId: "demo-unapproved",
      policy: POLICY,
      provider: PROVIDER,
      requestId,
    });
    return { unexpected: true };
  } catch (err) {
    const refused = await fetchApi({
      "x-request-id": requestId,
      "x-kleidi-passport": Buffer.from(JSON.stringify({ fake: true }), "utf8").toString("base64url"),
    });
    return {
      refused: true,
      proveError: String(err.message ?? err),
      apiStatus: refused.status,
      api: refused.body,
    };
  }
}
