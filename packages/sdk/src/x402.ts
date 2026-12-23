/**
 * x402 adapter for Kleidi.
 *
 * Compatibility with public facilitators is unproven: some reject smart-account
 * payments when extra events appear. Kleidi's vault emits no events in
 * __check_auth. The recipient must still be approved on-chain.
 *
 * This adapter pays a 402 challenge by sending a vault payment to the listed
 * recipient, then retries the API with the receipt requestId.
 */
import { Kleidi } from "./index.ts";

export async function payX402Challenge(
  wallet: Kleidi,
  challenge: { amount: string; recipient: string },
  requestId: string,
) {
  return wallet.pay({
    to: challenge.recipient,
    amount: BigInt(challenge.amount),
    requestId,
  });
}

export async function fetchPaid(wallet: Kleidi, url: string, requestId: string) {
  const first = await fetch(url);
  if (first.status !== 402) return first;
  const challenge = await first.json();
  await payX402Challenge(wallet, challenge, requestId);
  return fetch(url, { headers: { "x-request-id": requestId } });
}

export async function fetchPassportPaid(
  wallet: Kleidi,
  url: string,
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
  await wallet.pay({
    to: unpaidBody.recipient,
    amount: BigInt(unpaidBody.amount),
    requestId,
    quotedPrice: BigInt(unpaidBody.amount),
    requestBody: requestId,
  });
  const served = await fetch(url, { headers });
  return { status: served.status, body: await served.json() };
}
