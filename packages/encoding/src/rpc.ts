import { Keypair, rpc, xdr } from "@stellar/stellar-sdk";

const BUSY_WAITS_MS = [500, 1000, 2000, 4000];

/** The server refused the request before doing anything with it. */
function refused(error: any): boolean {
  if (error?.code === -32004 || error?.response?.status === 429) return true;
  return /queue full|retry later|too many requests/i.test(String(error?.message ?? ""));
}

/** The request may or may not have arrived. Only safe to repeat when it changes nothing. */
function dropped(error: any): boolean {
  const status = error?.response?.status;
  return status === undefined || [502, 503, 504].includes(status);
}

/** The RPC server stayed busy or could not be reached. */
export class RpcUnavailableError extends Error {
  code = "RPC_UNAVAILABLE";
  hint = "Try again in a minute, or use another server with KLEIDI_RPC_URL.";
  constructor(url: string, cause: any) {
    const reason = cause?.message || cause?.code || "no answer";
    super(`the Stellar RPC server ${new URL(url).host} is not answering: ${reason}`, { cause });
    this.name = "RpcUnavailableError";
  }
}

/**
 * A Stellar RPC connection that waits and retries when the server is busy.
 * Public servers regularly answer "preflight queue full; retry later".
 * Sending a transaction is repeated only after a clear refusal, so callers can
 * still tell "was not sent" from "may have been sent".
 */
export function openRpc(network: { rpcUrl: string; allowHttp?: boolean }): rpc.Server {
  const server = new rpc.Server(network.rpcUrl, { allowHttp: network.allowHttp });
  const http = server.httpClient as any;
  const post = http.post.bind(http);
  http.post = async (url: string, body: any, config?: unknown) => {
    for (let attempt = 0; ; attempt++) {
      const wait = BUSY_WAITS_MS[attempt];
      let retry: boolean;
      let unavailable: boolean;
      let result: any;
      let failure: unknown;
      try {
        result = await post(url, body, config);
        if (!result.data?.error) return result;
        retry = unavailable = refused(result.data.error);
      } catch (error) {
        failure = error;
        unavailable = refused(error) || dropped(error);
        retry = refused(error) || (body?.method !== "sendTransaction" && attempt < 2 && dropped(error));
      }
      if (!retry || wait === undefined) {
        if (unavailable) throw new RpcUnavailableError(network.rpcUrl, failure ?? result.data.error);
        if (failure) throw failure;
        return result;
      }
      await new Promise((resolve) => setTimeout(resolve, wait * (0.75 + Math.random() / 2)));
    }
  };
  const getAccount = server.getAccount.bind(server);
  server.getAccount = async (address: string) => {
    try {
      return await getAccount(address);
    } catch (error) {
      // The Stellar SDK reports every failure as "Account not found". Ask again to get the real one.
      const accountId = Keypair.fromPublicKey(address).xdrPublicKey();
      const key = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId }));
      const { entries } = await server.getLedgerEntries(key);
      if (!entries.length) throw error;
      return getAccount(address);
    }
  };
  return server;
}
