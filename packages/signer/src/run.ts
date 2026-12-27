import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir, projectRoot, resolveNetwork } from "@kleidi/shared";
import { ensureToken, startSigner } from "./index.ts";

/** Start the signer for the wallet in this project. */
export function runSigner() {
  const secrets = dataDir(projectRoot());
  const walletPath = join(secrets, "wallet.json");
  if (!existsSync(walletPath)) {
    console.error(`no wallet found at ${walletPath}`);
    process.exit(1);
  }
  const wallet = JSON.parse(readFileSync(walletPath, "utf8"));
  const savedPort = wallet.signerUrl ? new URL(wallet.signerUrl).port : "";
  const port = Number(process.env.KLEIDI_SIGNER_PORT ?? (savedPort || 8787));
  const { server } = startSigner({
    dataDir: join(secrets, "signer"),
    token: ensureToken(join(secrets, "signer.token")),
    networkPassphrase: resolveNetwork(wallet).passphrase,
    vaultAddress: wallet.vaultAddress,
    host: process.env.KLEIDI_SIGNER_HOST ?? "127.0.0.1",
    port,
  });
  server.on("listening", () => console.error(`kleidi signer listening on port ${port}`));
  server.on("error", (err: NodeJS.ErrnoException) => {
    console.error(err.code === "EADDRINUSE" ? `port ${port} is already in use` : err.message);
    process.exit(1);
  });
}
