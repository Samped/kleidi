/**
 * x402 adapter for Kleidi.
 *
 * Compatibility with public facilitators is unproven: some reject smart-account
 * payments when extra events appear. Kleidi's vault emits no events in
 * __check_auth. The recipient must still be approved on-chain.
 *
 * This adapter pays a 402 challenge only when the caller pins the expected
 * recipient, amount, and network.
 */
import { Kleidi } from "./index.ts";

export type PaidChallenge = {
  amount: string;
  recipient: string;
  network?: string;
};

export type ExpectedPayment = {
  recipient: string;
  amount: bigint;
  network?: string;
};

function assertChallenge(challenge: PaidChallenge, expected: ExpectedPayment) {
  if (challenge.recipient !== expected.recipient) {
    throw new Error("402 recipient does not match the expected payee");
  }
  if (BigInt(challenge.amount) !== expected.amount) {
    throw new Error("402 amount does not match the expected price");
  }
  const network = expected.network ?? "stellar:testnet";
  if (challenge.network && challenge.network !== network) {
    throw new Error("402 network does not match the expected network");
  }
}

export async function payX402Challenge(
  wallet: Kleidi,
  challenge: PaidChallenge,
  requestId: string,
  expected: ExpectedPayment,
) {
  assertChallenge(challenge, expected);
  return wallet.pay({
    to: expected.recipient,
    amount: expected.amount,
    requestId,
    quotedPrice: expected.amount,
  });
}

export async function fetchPaid(
  wallet: Kleidi,
  url: string,
  requestId: string,
  expected: ExpectedPayment,
) {
  const first = await fetch(url);
  if (first.status !== 402) return first;
  const challenge = await first.json();
  await payX402Challenge(wallet, challenge, requestId, expected);
  return fetch(url, { headers: { "x-request-id": requestId } });
}

export async function fetchPassportPaid(
  wallet: Kleidi,
  url: string,
  expected: ExpectedPayment,
  policy = "verified-business",
) {
  const challengeRes = await fetch(url);
  const challenge = await challengeRes.json();
  if (challengeRes.status !== 401) return { status: challengeRes.status, body: challenge };
  const requestId = String(challenge.requestId);
  const passport = await wallet.prove(policy, {
    provider: String(challenge.provider),
    requestId,
  });
  const headers = {
    "x-request-id": requestId,
    "x-kleidi-passport": Buffer.from(JSON.stringify(passport), "utf8").toString("base64url"),
  };
  const unpaid = await fetch(url, { headers });
  const unpaidBody = await unpaid.json();
  if (unpaid.status !== 402) return { status: unpaid.status, body: unpaidBody };
  assertChallenge(unpaidBody, expected);
  await wallet.pay({
    to: expected.recipient,
    amount: expected.amount,
    requestId,
    quotedPrice: expected.amount,
    requestBody: requestId,
  });
  const served = await fetch(url, { headers });
  return { status: served.status, body: await served.json() };
}
