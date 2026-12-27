import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir, projectRoot } from "@kleidi/shared";

function wallet() {
  const secrets = dataDir(projectRoot());
  const path = join(secrets, "wallet.json");
  if (!existsSync(path)) throw new Error("no wallet found; run `kleidi init` first");
  const state = JSON.parse(readFileSync(path, "utf8"));
  return {
    secrets,
    url: (state.signerUrl ?? "http://127.0.0.1:8787") as string,
    vault: state.vaultAddress as string,
    token: readFileSync(join(secrets, "signer.token"), "utf8").trim(),
  };
}

async function health({ url, token, vault }: ReturnType<typeof wallet>) {
  const res = await fetch(`${url}/health`, { headers: { authorization: `Bearer ${token}` } }).catch(
    () => null,
  );
  if (!res) return null;
  const body = (await res.json().catch(() => ({}))) as { pid?: number; vault?: string };
  if (!res.ok || body.vault !== vault) {
    throw new Error(`${url} is used by another program or another wallet's signer; choose a different port`);
  }
  return body;
}

/** Run the signer in the background. */
export async function startSigner() {
  const info = wallet();
  if (await health(info)) return { running: true, url: info.url };
  const log = join(info.secrets, "signer.log");
  const fd = openSync(log, "a", 0o600);
  const child = spawn(process.execPath, [...process.execArgv, process.argv[1]!, "signer"], {
    detached: true,
    stdio: ["ignore", fd, fd],
  });
  child.unref();
  closeSync(fd);
  for (let i = 0; i < 40; i++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (await health(info)) return { running: true, url: info.url, log };
    if (child.exitCode !== null) break;
  }
  throw new Error(`the signer did not start; see ${log}`);
}

export async function stopSigner() {
  const running = await health(wallet());
  if (!running?.pid) return { running: false };
  process.kill(running.pid, "SIGTERM");
  return { running: false, stopped: running.pid };
}
