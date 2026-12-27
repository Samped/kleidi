/** Buy from examples/passport-api: prove a passport, then pay exactly the expected price. */
import type { Kleidi } from "./index.ts";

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
