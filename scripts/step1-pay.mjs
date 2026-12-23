#!/usr/bin/env node
/**
 * Step 1: one signed XLM payment from the official ML-DSA account on testnet.
 *
 * Flow matches Stellar's ML-DSA client-signing docs:
 * simulate, authorizeEntry with ML-DSA-65, simulate again in enforce mode,
 * then submit with the second simulation's resources.
 *
 * Never logs seeds or secret keys.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import {
  Address,
  Asset,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  authorizeEntry,
  inspectAuthEntry,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const secretsDir = join(root, ".secrets");
const seedPath = join(secretsDir, "step1-mldsa.seed");
const feePayerPath = join(secretsDir, "step1-fee-payer.secret");
const recipientPath = join(secretsDir, "step1-recipient.secret");
const statePath = join(root, ".secrets", "step1-state.json");

const RPC_URL = "https://soroban-testnet.stellar.org";
const HORIZON_URL = "https://horizon-testnet.stellar.org";
const FRIENDBOT_URL = "https://friendbot.stellar.org";
const networkPassphrase = Networks.TESTNET;
const CONTEXT = new Uint8Array();
const PAYMENT_STROOPS = 10_000_000n; // 1 XLM

const server = new rpc.Server(RPC_URL);

function loadOrCreateSecret(path) {
  if (existsSync(path)) {
    return Keypair.fromSecret(readFileSync(path, "utf8").trim());
  }
  const kp = Keypair.random();
  writeFileSync(path, kp.secret(), { mode: 0o600 });
  return kp;
}

function loadMlDsaKeys() {
  if (!existsSync(seedPath)) {
    throw new Error("missing .secrets/step1-mldsa.seed; run npm run step1:keygen first");
  }
  const seed = Buffer.from(readFileSync(seedPath, "utf8").trim(), "hex");
  if (seed.length !== 32) {
    throw new Error("ML-DSA seed file is not 32 bytes");
  }
  return ml_dsa65.keygen(seed);
}

async function friendbot(address) {
  const url = `${FRIENDBOT_URL}?addr=${encodeURIComponent(address)}`;
  let lastError;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
      const body = await res.text();
      // Already-funded classic accounts fail Friendbot; treat that as success
      // when Horizon still shows the account. Contract addresses are not on
      // Horizon, so a later SAC balance check decides whether funding worked.
      if (address.startsWith("G")) {
        const existing = await fetch(`${HORIZON_URL}/accounts/${address}`);
        if (existing.ok) return;
      } else if (body.toLowerCase().includes("already funded") || res.status === 400) {
        return;
      }
      lastError = new Error(`friendbot failed for ${address}: ${res.status} ${body}`);
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
  }
  throw lastError;
}

async function sacBalance(holder, sourceAccount) {
  const sac = Asset.native().contractId(networkPassphrase);
  const tx = new TransactionBuilder(await server.getAccount(sourceAccount), {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: sac,
        function: "balance",
        args: [Address.fromString(holder).toScVal()],
      }),
    )
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim)) {
    throw new Error(`balance simulation failed: ${sim.error}`);
  }
  const raw = sim.result?.retval;
  if (!raw) throw new Error("balance simulation returned no value");
  return BigInt(scValToNative(raw));
}

async function transferFromMlDsaAccount({ account, secretKey, to, stroops, feePayer }) {
  const call = {
    contract: Asset.native().contractId(networkPassphrase),
    function: "transfer",
    args: [
      Address.fromString(account).toScVal(),
      Address.fromString(to).toScVal(),
      nativeToScVal(stroops, { type: "i128" }),
    ],
  };
  const build = async (auth) =>
    new TransactionBuilder(await server.getAccount(feePayer.publicKey()), {
      fee: BASE_FEE,
      networkPassphrase,
    })
      .addOperation(Operation.invokeContractFunction(auth ? { ...call, auth } : call))
      .setTimeout(120)
      .build();

  const recorded = await server.simulateTransaction(await build());
  if (!rpc.Api.isSimulationSuccess(recorded)) {
    throw new Error(`recording simulation failed: ${recorded.error}`);
  }

  const { sequence } = await server.getLatestLedger();
  const validUntil = sequence + 100;
  const auth = await Promise.all(
    recorded.result.auth.map((entry) =>
      inspectAuthEntry(entry).address !== account
        ? entry
        : authorizeEntry(
            entry,
            async (_preimage, payload) => ({
              signatureScVal: xdr.ScVal.scvBytes(
                ml_dsa65.sign(payload, secretKey, { context: CONTEXT }),
              ),
            }),
            validUntil,
            networkPassphrase,
          ),
    ),
  );

  const signedTx = await build(auth);
  const enforced = await server.simulateTransaction(signedTx, undefined, "enforce");
  if (!rpc.Api.isSimulationSuccess(enforced)) {
    throw new Error(`enforcing simulation failed: ${enforced.error}`);
  }

  const tx = rpc.assembleTransaction(signedTx, enforced).build();
  tx.sign(feePayer);
  const sent = await server.sendTransaction(tx);
  if (sent.status !== "PENDING") {
    throw new Error(`send failed: ${sent.status} ${sent.errorResult ?? ""}`);
  }
  const polled = await server.pollTransaction(sent.hash);
  return { hash: sent.hash, polled };
}

async function main() {
  mkdirSync(secretsDir, { recursive: true, mode: 0o700 });

  const contractId = process.env.KLEIDI_STEP1_CONTRACT;
  if (!contractId || !contractId.startsWith("C")) {
    throw new Error("set KLEIDI_STEP1_CONTRACT to the deployed C... account id");
  }

  const { publicKey, secretKey } = loadMlDsaKeys();
  const feePayer = loadOrCreateSecret(feePayerPath);
  const recipient = loadOrCreateSecret(recipientPath);

  console.log("fee payer:", feePayer.publicKey());
  console.log("recipient:", recipient.publicKey());
  console.log("ml-dsa account:", contractId);
  console.log("ml-dsa public key bytes:", publicKey.length);

  await friendbot(feePayer.publicKey());
  await friendbot(recipient.publicKey());
  await friendbot(contractId);

  const beforeVault = await sacBalance(contractId, feePayer.publicKey());
  const beforeRecipient = await sacBalance(recipient.publicKey(), feePayer.publicKey());
  console.log("vault XLM stroops before:", beforeVault.toString());
  console.log("recipient XLM stroops before:", beforeRecipient.toString());

  if (beforeVault < PAYMENT_STROOPS) {
    throw new Error("vault does not have enough XLM for the 1 XLM test payment");
  }

  const result = await transferFromMlDsaAccount({
    account: contractId,
    secretKey,
    to: recipient.publicKey(),
    stroops: PAYMENT_STROOPS,
    feePayer,
  });

  if (result.polled.status !== "SUCCESS") {
    throw new Error(`payment failed: ${result.polled.status}`);
  }

  const afterVault = await sacBalance(contractId, feePayer.publicKey());
  const afterRecipient = await sacBalance(recipient.publicKey(), feePayer.publicKey());

  const state = {
    network: "testnet",
    contractId,
    feePayer: feePayer.publicKey(),
    recipient: recipient.publicKey(),
    txHash: result.hash,
    paymentStroops: PAYMENT_STROOPS.toString(),
    vaultBefore: beforeVault.toString(),
    vaultAfter: afterVault.toString(),
    recipientBefore: beforeRecipient.toString(),
    recipientAfter: afterRecipient.toString(),
  };
  writeFileSync(statePath, JSON.stringify(state, null, 2));

  console.log("payment tx:", result.hash);
  console.log("vault XLM stroops after:", afterVault.toString());
  console.log("recipient XLM stroops after:", afterRecipient.toString());

  if (afterRecipient !== beforeRecipient + PAYMENT_STROOPS) {
    throw new Error("recipient balance did not increase by the payment amount");
  }
  if (afterVault !== beforeVault - PAYMENT_STROOPS) {
    throw new Error("vault balance did not decrease by the payment amount");
  }

  console.log("step 1 payment succeeded");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
