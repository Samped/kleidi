/** Create a wallet: keys, a deployed vault, funds, and extra payment lanes. */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  nativeToScVal,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { keyHash } from "@kleidi/encoding";
import { atomicWrite, dataDir, projectRoot, tokenAddress } from "@kleidi/shared";
import { Kleidi } from "@kleidi/sdk";
import { KleidiSigner, ensureToken } from "@kleidi/signer";
import { address, connect, fund, send } from "./chain.ts";

export type InitOptions = {
  network?: string;
  rpcUrl?: string;
  token?: string;
  recipients: string[];
  maxPayment: bigint;
  dailyLimit: bigint;
  recoveryDelay: number;
  lanes: number;
  port: number;
  log(message: string): void;
};

const i128 = (value: bigint) => nativeToScVal(value, { type: "i128" });
const bytes = (value: Uint8Array) => nativeToScVal(Buffer.from(value), { type: "bytes" });

export async function init(opts: InitOptions) {
  const secrets = dataDir(projectRoot());
  const walletPath = join(secrets, "wallet.json");
  if (existsSync(walletPath)) {
    const saved = JSON.parse(readFileSync(walletPath, "utf8"));
    if (saved.setup) {
      opts.log("Continuing the earlier setup with its original settings");
      return finish(saved, secrets, opts.log);
    }
    throw new Error(`a wallet already exists at ${walletPath}; use another folder to make a new one`);
  }
  if (opts.maxPayment <= 0n || opts.dailyLimit < opts.maxPayment) {
    throw new Error("limits must be positive, and the daily limit at least the payment limit");
  }
  if (!Number.isInteger(opts.lanes) || opts.lanes < 1 || opts.lanes > 8) {
    throw new Error("lanes must be from 1 to 8");
  }
  for (const recipient of opts.recipients) Address.fromString(recipient);
  const chain = connect(opts);
  if (opts.token) {
    Address.fromString(tokenAddress(opts.token, chain.network.name));
    // A new test account cannot hold other tokens until it adds a trustline.
    if (!opts.recipients.length) throw new Error("--token also needs --recipient, an address that can receive it");
  }
  mkdirSync(secrets, { recursive: true, mode: 0o700 });

  const account = (name: string) => {
    const path = join(secrets, name);
    if (existsSync(path)) return Keypair.fromSecret(readFileSync(path, "utf8").trim());
    const created = Keypair.random();
    writeFileSync(path, created.secret(), { mode: 0o600 });
    return created;
  };
  const mldsaHash = (name: string) => {
    const path = join(secrets, name);
    if (!existsSync(path)) writeFileSync(path, randomBytes(32).toString("hex"), { mode: 0o600 });
    const seed = Buffer.from(readFileSync(path, "utf8").trim(), "hex");
    return bytes(keyHash(ml_dsa65.keygen(seed).publicKey));
  };

  opts.log("Creating keys");
  const feePayer = account("fee-payer.secret");
  const lanePayers = Array.from({ length: opts.lanes - 1 }, (_, i) => account(`fee-payer-${i + 1}.secret`));
  const testRecipient = opts.recipients.length ? null : account("recipient.secret");
  const recipients = testRecipient ? [testRecipient.publicKey()] : opts.recipients;
  const owner = mldsaHash("owner.seed");
  const guardians = ["guardian1.seed", "guardian2.seed", "guardian3.seed"].map(mldsaHash);

  opts.log(`Funding accounts on ${chain.network.name}`);
  const accounts = [feePayer, ...lanePayers, ...(testRecipient ? [testRecipient] : [])];
  await Promise.all(accounts.map((item) => fund(chain, item.publicKey())));

  opts.log("Deploying the vault");
  const token = opts.token ? tokenAddress(opts.token, chain.network.name) : Asset.native().contractId(chain.network.passphrase as Networks);
  const wasm = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../wasm/kleidi_vault.wasm"));
  await send(chain, feePayer, Operation.uploadContractWasm({ wasm }));
  const salt = randomBytes(32);
  const deploy = (lane0: xdr.ScVal) =>
    Operation.createCustomContract({
      address: Address.fromString(feePayer.publicKey()),
      wasmHash: createHash("sha256").update(wasm).digest(),
      salt,
      constructorArgs: [
        address(token),
        lane0,
        owner,
        xdr.ScVal.scvVec(guardians),
        xdr.ScVal.scvVec(recipients.map(address)),
        i128(opts.maxPayment),
        i128(opts.dailyLimit),
        nativeToScVal(opts.recoveryDelay, { type: "u64" }),
      ],
    });
  // Lane keys depend on the vault address, so learn the address from a dry run first.
  const vaultAddress = await predictAddress(chain, feePayer, deploy(bytes(Buffer.alloc(32))));
  const signer = new KleidiSigner({
    dataDir: join(secrets, "signer"),
    token: ensureToken(join(secrets, "signer.token")),
    networkPassphrase: chain.network.passphrase,
    vaultAddress,
  });
  await send(chain, feePayer, deploy(bytes(keyHash(signer.derive(0, 0).publicKey))));
  const state: WalletState = {
    network: chain.network.name,
    ...(opts.rpcUrl ? { rpcUrl: opts.rpcUrl } : {}),
    vaultAddress,
    token,
    recipient: recipients[0]!,
    recipients,
    recoveryDelay: opts.recoveryDelay,
    signerUrl: `http://127.0.0.1:${opts.port}`,
    setup: { funded: false, lanes: opts.lanes, dailyLimit: opts.dailyLimit.toString() },
  };
  save(secrets, state);
  return finish(state, secrets, opts.log);
}

type WalletState = {
  network: string;
  rpcUrl?: string;
  vaultAddress: string;
  token: string;
  recipient: string;
  recipients: string[];
  recoveryDelay: number;
  signerUrl: string;
  /** What is left to do. Removed when the wallet is ready. */
  setup?: { funded: boolean; lanes: number; dailyLimit: string };
};

function save(secrets: string, state: WalletState) {
  atomicWrite(join(secrets, "wallet.json"), JSON.stringify(state, null, 2));
}

/** Fund the vault and add lanes. Safe to run again after a failure. */
async function finish(state: WalletState, secrets: string, log: InitOptions["log"]) {
  const setup = state.setup!;
  const chain = connect(state);
  if (state.token !== Asset.native().contractId(chain.network.passphrase as Networks)) {
    log(`Send some of your token to the vault: ${state.vaultAddress}`);
  } else if (!setup.funded) {
    log("Funding the vault");
    await fund(chain, state.vaultAddress);
    setup.funded = true;
    save(secrets, state);
  }
  if (setup.lanes > 1) {
    const { addLane } = await import("./ops.mjs");
    const wallet = await Kleidi.load();
    for (let laneId = 1; laneId < setup.lanes; laneId++) {
      const exists = await wallet.lane(laneId).then(
        () => true,
        (err) => {
          if (err.code === "BAD_LANE") return false;
          throw err;
        },
      );
      if (exists) continue;
      log(`Adding payment lane ${laneId}`);
      await addLane(laneId, BigInt(setup.dailyLimit));
    }
  }
  const { setup: _done, ...ready } = state;
  save(secrets, ready);
  return {
    vaultAddress: state.vaultAddress,
    network: state.network,
    recipients: state.recipients,
    testRecipient: existsSync(join(secrets, "recipient.secret")),
    secrets,
  };
}

async function predictAddress(chain: ReturnType<typeof connect>, source: Keypair, operation: xdr.Operation) {
  const tx = new TransactionBuilder(await chain.server.getAccount(source.publicKey()), {
    fee: BASE_FEE,
    networkPassphrase: chain.network.passphrase,
  })
    .addOperation(operation)
    .setTimeout(60)
    .build();
  const sim = await chain.server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.retval) {
    throw new Error(`vault deployment was rejected: ${"error" in sim ? sim.error : "no address returned"}`);
  }
  return Address.fromScVal(sim.result.retval).toString();
}
