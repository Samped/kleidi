import {
  Address,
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
import { signatureScVal } from "../../encoding/src/index.ts";
import { provePassport, type PassportProof } from "../../passport/src/index.ts";
import { sha256Hex } from "../../shared/src/index.ts";
import { KleidiError, mapContractError } from "./errors.ts";

export { KleidiError } from "./errors.ts";

export type KleidiConfig = {
  network?: "testnet";
  rpcUrl?: string;
  vaultAddress: string;
  token: string;
  signerUrl: string;
  signerToken: string;
  feePayerSecret: string;
  recipients?: string[];
  passportAgentId?: string;
};

export class Kleidi {
  private server: rpc.Server;
  private feePayer: Keypair;
  private passphrase = Networks.TESTNET;

  constructor(private cfg: KleidiConfig) {
    this.server = new rpc.Server(cfg.rpcUrl ?? "https://soroban-testnet.stellar.org");
    this.feePayer = Keypair.fromSecret(cfg.feePayerSecret);
  }

  private async feeAccount() {
    let last: unknown;
    for (let i = 0; i < 5; i++) {
      try {
        return await this.server.getAccount(this.feePayer.publicKey());
      } catch (err) {
        last = err;
        await new Promise((r) => setTimeout(r, 500 * (i + 1)));
      }
    }
    throw last;
  }

  static async create(cfg: KleidiConfig) {
    return new Kleidi(cfg);
  }

  private async signer(path: string, body?: unknown) {
    const res = await fetch(`${this.cfg.signerUrl}${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        authorization: `Bearer ${this.cfg.signerToken}`,
        "content-type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    if (!res.ok) {
      throw new KleidiError(data.code ?? "UNKNOWN", data.error ?? "signer error");
    }
    return data;
  }

  async status() {
    const tx = new TransactionBuilder(await this.feeAccount(), {
      fee: BASE_FEE,
      networkPassphrase: this.passphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: this.cfg.vaultAddress,
          function: "status",
          args: [],
        }),
      )
      .setTimeout(60)
      .build();
    const sim = await this.server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.retval) {
      throw mapContractError(String((sim as any).error ?? "status failed"));
    }
    const native = scValToNative(sim.result.retval);
    const balance = await this.tokenBalance(this.cfg.vaultAddress);
    return { ...native, lane0_key_hash: hexBytes(native.lane0_key_hash), balance: balance.toString() };
  }

  async tokenBalance(holder: string): Promise<bigint> {
    const tx = new TransactionBuilder(await this.feeAccount(), {
      fee: BASE_FEE,
      networkPassphrase: this.passphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: this.cfg.token,
          function: "balance",
          args: [Address.fromString(holder).toScVal()],
        }),
      )
      .setTimeout(60)
      .build();
    const sim = await this.server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.retval) {
      throw new Error(`balance failed: ${(sim as any).error}`);
    }
    return BigInt(scValToNative(sim.result.retval));
  }

  async prove(
    policy: string,
    binding: { provider: string; requestId: string },
  ): Promise<PassportProof> {
    if (!this.cfg.passportAgentId) {
      throw new KleidiError("UNKNOWN", "wallet has no passport agent id");
    }
    try {
      return await provePassport({
        agentId: this.cfg.passportAgentId,
        policy,
        provider: binding.provider,
        requestId: binding.requestId,
      });
    } catch (err) {
      throw new KleidiError("UNKNOWN", err instanceof Error ? err.message : String(err));
    }
  }

  async check(opts: { to: string; amount: bigint; laneId?: number }) {
    const status = await this.status();
    if (status.frozen) throw new KleidiError("FROZEN", "vault is frozen");
    if (opts.amount <= 0n || opts.amount > BigInt(status.max_payment)) {
      throw new KleidiError("LIMIT_EXCEEDED", "amount exceeds max_payment");
    }
    if (this.cfg.recipients && !this.cfg.recipients.includes(opts.to)) {
      throw new KleidiError("RECIPIENT_NOT_ALLOWED", "recipient is not on the vault allow list");
    }
    return { ok: true, status };
  }

  async pay(opts: {
    to: string;
    amount: bigint;
    requestId: string;
    laneId?: number;
    quotedPrice?: bigint;
    requestBody?: string;
  }) {
    const existing = await this.receipt(opts.requestId);
    if (existing?.status === "confirmed") {
      throw new KleidiError("PENDING", "requestId already paid");
    }
    await this.check(opts);
    const laneId = opts.laneId ?? 0;
    const status = await this.status();
    const step = Number(laneId === 0 ? status.lane0_step : (await this.lane(laneId)).step);

    const call = {
      contract: this.cfg.token,
      function: "transfer",
      args: [
        Address.fromString(this.cfg.vaultAddress).toScVal(),
        Address.fromString(opts.to).toScVal(),
        nativeToScVal(opts.amount, { type: "i128" }),
      ],
    };
    const build = async (auth?: xdr.SorobanAuthorizationEntry[]) =>
      new TransactionBuilder(await this.feeAccount(), {
        fee: BASE_FEE,
        networkPassphrase: this.passphrase,
      })
        .addOperation(Operation.invokeContractFunction(auth ? { ...call, auth } : call))
        .setTimeout(120)
        .build();

    const recorded = await this.server.simulateTransaction(await build());
    if (!rpc.Api.isSimulationSuccess(recorded)) {
      throw mapContractError(JSON.stringify(recorded));
    }
    const { sequence } = await this.server.getLatestLedger();
    const validUntil = sequence + 100;
    const auth = await Promise.all(
      recorded.result!.auth.map(async (entry) => {
        if (inspectAuthEntry(entry).address !== this.cfg.vaultAddress) return entry;
        return authorizeEntry(
          entry,
          async (_preimage, payload) => {
            const signed = await this.signer("/sign-payment", {
              requestId: opts.requestId,
              laneId,
              step,
              signaturePayloadHex: Buffer.from(payload).toString("hex"),
              token: this.cfg.token,
              to: opts.to,
              amount: opts.amount.toString(),
              quotedPrice: (opts.quotedPrice ?? opts.amount).toString(),
              requestHash: sha256Hex(opts.requestBody ?? opts.requestId),
            });
            return {
              signatureScVal: signatureScVal({
                publicKey: Buffer.from(signed.publicKeyHex, "hex"),
                nextKeyHash: Buffer.from(signed.nextKeyHashHex, "hex"),
                intentHash: Buffer.from(signed.intentHashHex, "hex"),
                laneId,
                sig: Buffer.from(signed.signatureHex, "hex"),
                signaturePayload: Buffer.from(payload),
              }),
            };
          },
          validUntil,
          this.passphrase,
        );
      }),
    );

    const signedTx = await build(auth);
    await this.signer("/save-entry", {
      requestId: opts.requestId,
      signedEntryXdr: auth.map((entry) => entry.toXDR("base64")),
      validUntilLedger: validUntil,
    });
    const enforced = await this.server.simulateTransaction(signedTx, undefined, "enforce");
    if (!rpc.Api.isSimulationSuccess(enforced)) {
      await this.signer("/mark", { requestId: opts.requestId, status: "failed" });
      throw mapContractError(JSON.stringify(enforced));
    }
    const tx = rpc.assembleTransaction(signedTx, enforced).build();
    tx.sign(this.feePayer);
    const sent = await this.server.sendTransaction(tx);
    if (sent.status !== "PENDING") {
      throw new Error(`send failed: ${sent.status}`);
    }
    const polled = await this.server.pollTransaction(sent.hash);
    if (polled.status !== "SUCCESS") {
      await this.signer("/mark", { requestId: opts.requestId, status: "failed" });
      throw mapContractError(JSON.stringify(polled));
    }
    await this.signer("/mark", {
      requestId: opts.requestId,
      status: "confirmed",
      txHash: sent.hash,
    });
    return { hash: sent.hash, stepBefore: step };
  }

  async lane(laneId: number) {
    const tx = new TransactionBuilder(await this.feeAccount(), {
      fee: BASE_FEE,
      networkPassphrase: this.passphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: this.cfg.vaultAddress,
          function: "lane",
          args: [nativeToScVal(laneId, { type: "u32" })],
        }),
      )
      .setTimeout(60)
      .build();
    const sim = await this.server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.retval) {
      throw mapContractError(String((sim as any).error ?? "lane failed"));
    }
    return scValToNative(sim.result.retval);
  }

  async receipt(requestId: string) {
    const data = await this.signer(`/receipt/${encodeURIComponent(requestId)}`);
    return data.receipt;
  }

  async recoverPending(chainStep?: number) {
    const pendingState = await this.signer("/pending");
    const pendingList = pendingState.pendingAll?.length
      ? pendingState.pendingAll
      : pendingState.pending
        ? [pendingState.pending]
        : [];
    if (!pendingList.length) return { recovered: false };
    const results: Array<Record<string, unknown>> = [];
    for (const pending of pendingList) {
      const status = await this.status();
      const step =
        chainStep ??
        Number(pending.laneId === 0 ? status.lane0_step : (await this.lane(pending.laneId)).step);
      if (pending.step === step) {
        if (pending.signedEntryXdr) {
          try {
            const hash = await this.resubmit(pending);
            results.push({ recovered: true, resubmittedSavedEntry: true, hash, requestId: pending.requestId });
            continue;
          } catch {
            // Saved entry expired or was rejected; resign the same intent and next key.
          }
        }
        const paid = await this.pay({
          to: pending.to,
          amount: BigInt(pending.amount),
          requestId: pending.requestId,
          laneId: pending.laneId,
        });
        results.push({ recovered: true, resigned: true, hash: paid.hash, requestId: pending.requestId });
      } else {
        await this.signer("/mark", { requestId: pending.requestId, status: "confirmed" });
        results.push({ recovered: true, alreadyOnChain: true, requestId: pending.requestId });
      }
    }
    return { recovered: true, results };
  }

  private async resubmit(pending: {
    requestId: string;
    to: string;
    amount: string;
    signedEntryXdr: string;
  }) {
    const auth = pending.signedEntryXdr
      .split(",")
      .filter(Boolean)
      .map((xdrValue) => xdr.SorobanAuthorizationEntry.fromXDR(xdrValue, "base64"));
    const tx = new TransactionBuilder(await this.feeAccount(), {
      fee: BASE_FEE,
      networkPassphrase: this.passphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: this.cfg.token,
          function: "transfer",
          args: [
            Address.fromString(this.cfg.vaultAddress).toScVal(),
            Address.fromString(pending.to).toScVal(),
            nativeToScVal(BigInt(pending.amount), { type: "i128" }),
          ],
          auth,
        }),
      )
      .setTimeout(120)
      .build();
    const enforced = await this.server.simulateTransaction(tx, undefined, "enforce");
    if (!rpc.Api.isSimulationSuccess(enforced)) {
      throw mapContractError(JSON.stringify(enforced));
    }
    const assembled = rpc.assembleTransaction(tx, enforced).build();
    assembled.sign(this.feePayer);
    const sent = await this.server.sendTransaction(assembled);
    if (sent.status !== "PENDING") throw new Error(`send failed: ${sent.status}`);
    const polled = await this.server.pollTransaction(sent.hash);
    if (polled.status !== "SUCCESS") throw mapContractError(JSON.stringify(polled));
    await this.signer("/mark", {
      requestId: pending.requestId,
      status: "confirmed",
      txHash: sent.hash,
    });
    return sent.hash;
  }
}

function hexBytes(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array) return Buffer.from(value).toString("hex");
  if (value && typeof value === "object") {
    const bytes = Object.values(value as Record<string, number>);
    if (bytes.length === 32) return Buffer.from(bytes).toString("hex");
  }
  return String(value ?? "");
}
