/**
 * Connect this computer to an online wallet. The file comes from the website. It holds the key of
 * one payment lane, and never the owner or guardian keys, so what runs here cannot change the rules.
 */
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { StrKey } from "@stellar/stellar-sdk";
import { keyHash } from "@kleidi/encoding";
import { Kleidi } from "@kleidi/sdk";
import { atomicWrite, dataDir, projectRoot, resolveNetwork } from "@kleidi/shared";
import { KleidiSigner, ensureToken } from "@kleidi/signer";

type Connection = { kind: string; network: string; vault: string; token: string; lane: number; seed: string; feePayer: string };

function readConnection(path: string): Connection {
  if (!existsSync(path)) throw new Error(`there is no file at ${path}`);
  let file: Connection | undefined;
  try {
    file = JSON.parse(readFileSync(path, "utf8"));
  } catch {}
  const good =
    file?.kind === "kleidi-connection" &&
    typeof file.network === "string" &&
    StrKey.isValidContract(file.vault) &&
    StrKey.isValidContract(file.token) &&
    Number.isInteger(file.lane) && file.lane >= 1 && file.lane <= 7 &&
    /^[0-9a-f]{64}$/.test(file.seed) &&
    StrKey.isValidEd25519SecretSeed(file.feePayer);
  if (!good) throw new Error("that is not a Kleidi connection file; download one from Integrate in your online dashboard");
  return file!;
}

const isFree = (port: number) =>
  new Promise<boolean>((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });

export async function connectWallet(path: string, port?: number) {
  const file = readConnection(path);
  const secrets = dataDir(projectRoot());
  const walletPath = join(secrets, "wallet.json");
  if (existsSync(walletPath)) throw new Error(`a wallet already exists at ${walletPath}; use another folder for this one`);
  // Another wallet's signer may be using the usual port.
  let signerPort = port ?? 8787;
  while (port === undefined && !(await isFree(signerPort))) signerPort++;
  const signerUrl = `http://127.0.0.1:${signerPort}`;

  atomicWrite(join(secrets, ".gitignore"), "*\n");
  atomicWrite(join(secrets, "signer", "master.seed"), file.seed);
  atomicWrite(join(secrets, "fee-payer.secret"), file.feePayer);
  const signerToken = ensureToken(join(secrets, "signer.token"));
  const wallet = new Kleidi({ network: file.network, vaultAddress: file.vault, token: file.token, signerUrl, signerToken, feePayerSecret: file.feePayer, lanes: [file.lane] });
  const signer = new KleidiSigner({ dataDir: join(secrets, "signer"), token: signerToken, networkPassphrase: resolveNetwork(file).passphrase, vaultAddress: file.vault });
  const lane = await wallet.lane(file.lane);
  if (!keyHash(signer.derive(file.lane, Number(lane.step)).publicKey).equals(Buffer.from(lane.key_hash))) {
    throw new Error("this file no longer works, because the wallet's keys were replaced; download a new one from Integrate in your online dashboard");
  }
  const recipients = await wallet.recipients();
  // Without a list of recipients, the wallet reads it from the vault, so the owner's changes count here at once.
  atomicWrite(walletPath, JSON.stringify({ network: file.network, vaultAddress: file.vault, token: file.token, signerUrl, lanes: [file.lane] }, null, 2));
  return { vault: file.vault, token: file.token, network: file.network, lane: file.lane, budget: BigInt(lane.budget), recipients, secrets };
}
