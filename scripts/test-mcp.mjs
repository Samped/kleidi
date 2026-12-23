#!/usr/bin/env node
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const child = spawn("npx", ["tsx", "packages/mcp/src/index.ts"], {
  cwd: root,
  stdio: ["pipe", "pipe", "pipe"],
});

let buf = "";
const pending = new Map();
child.stdout.on("data", (chunk) => {
  buf += chunk.toString("utf8");
  let idx;
  while ((idx = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  }
});

function rpc(id, method, params) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 30000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      resolve(msg);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

try {
  const init = await rpc(1, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "kleidi-test", version: "0.0.1" },
  });
  if (init.error) throw new Error(JSON.stringify(init.error));
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  const tools = await rpc(2, "tools/list", {});
  const names = (tools.result?.tools ?? []).map((t) => t.name).sort();
  const expected = ["wallet_check", "wallet_pay", "wallet_receipt", "wallet_status"];
  if (JSON.stringify(names) !== JSON.stringify(expected)) {
    throw new Error(`unexpected tools: ${names.join(",")}`);
  }
  const status = await rpc(3, "tools/call", { name: "wallet_status", arguments: {} });
  const statusText = status.result?.content?.[0]?.text ?? "";
  if (status.result?.isError || !statusText.includes("lane0_step")) {
    throw new Error(`wallet_status failed: ${JSON.stringify(status)}`);
  }
  const stranger = await rpc(4, "tools/call", {
    name: "wallet_pay",
    arguments: {
      to: "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H",
      amount: "1000000",
      requestId: `mcp-stranger-${Date.now()}`,
    },
  });
  const strangerText = stranger.result?.content?.[0]?.text ?? "";
  if (!strangerText.includes("RECIPIENT_NOT_ALLOWED")) {
    throw new Error(`stranger pay was not rejected: ${strangerText}`);
  }
  console.log(JSON.stringify({ tools: names, status: status.result, stranger: strangerText }, null, 2));
} finally {
  child.kill();
}
