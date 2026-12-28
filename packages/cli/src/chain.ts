import { Address, BASE_FEE, Contract, Keypair, TransactionBuilder, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { openRpc } from "@kleidi/encoding";
import { resolveNetwork, type NetworkOptions } from "@kleidi/shared";
import { mapContractError } from "@kleidi/sdk";

export type Network = ReturnType<typeof resolveNetwork>;

export function connect(opts: NetworkOptions): { network: Network; server: rpc.Server } {
  const network = resolveNetwork(opts);
  return { network, server: openRpc(network) };
}

/** Simulate, sign with one account, send, and wait. Returns the contract's result. */
export async function send(
  { network, server }: ReturnType<typeof connect>,
  source: Keypair,
  operation: xdr.Operation,
) {
  const tx = new TransactionBuilder(await server.getAccount(source.publicKey()), {
    fee: BASE_FEE,
    networkPassphrase: network.passphrase,
  })
    .addOperation(operation)
    .setTimeout(120)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim)) throw mapContractError(JSON.stringify(sim));
  const ready = rpc.assembleTransaction(tx, sim).build();
  ready.sign(source);
  let sent = await server.sendTransaction(ready);
  for (let i = 1; sent.status === "TRY_AGAIN_LATER" && i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1000 * i));
    sent = await server.sendTransaction(ready);
  }
  if (sent.status !== "PENDING" && sent.status !== "DUPLICATE") {
    throw new Error(`transaction was not accepted: ${sent.status}`);
  }
  const done = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`transaction ${sent.hash} did not succeed: ${done.status}`);
  }
  return { hash: sent.hash, result: done.returnValue };
}

/** Fund an account or contract with test XLM. */
export async function fund(chain: ReturnType<typeof connect>, address: string) {
  await askFaucet(chain, address);
  if (!address.startsWith("G")) return;
  // The RPC server learns about a new account a little after the faucet answers.
  for (let i = 0; i < 30; i++) {
    if (await chain.server.getAccount(address).catch(() => null)) return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`${address} was funded but is not visible yet; run the command again`);
}

async function askFaucet({ network, server }: ReturnType<typeof connect>, address: string) {
  let last: unknown;
  for (let i = 0; i < 4; i++) {
    try {
      const res = await fetch(`${network.friendbotUrl}/?addr=${address}`);
      if (res.ok) return;
      last = new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
      // The faucet refuses accounts it has already funded.
      if (address.startsWith("G") && (await server.getAccount(address).catch(() => null))) return;
    } catch (err) {
      last = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000 * (i + 1)));
  }
  throw new Error(`could not fund ${address}: ${(last as Error).message}`);
}

export const address = (value: string) => Address.fromString(value).toScVal();

/** Whether guardians have started to replace the vault's payment keys. */
export async function recoveryWaiting(state: NetworkOptions & { vaultAddress: string }): Promise<boolean> {
  const { server } = connect(state);
  const { entries } = await server.getLedgerEntries(new Contract(state.vaultAddress).getFootprint());
  const data = entries[0]?.val;
  if (data?.type !== "contractData" || data.contractData.val.type !== "scvContractInstance") return false;
  const storage = data.contractData.val.instance.storage ?? [];
  return storage.some((item) => [scValToNative(item.key)].flat()[0] === "Recovery");
}
