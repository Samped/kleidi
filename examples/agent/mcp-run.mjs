#!/usr/bin/env node
/**
 * Example agent that talks to the Kleidi MCP server. It never sees keys.
 */
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const child = spawn("npx", ["tsx", "packages/mcp/src/index.ts"], {
  cwd: root,
  stdio: ["pipe", "pipe", "inherit"],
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
    if (msg.id && pending.has(msg.id)) pending.get(msg.id)(msg);
  }
});

function rpc(id, method, params) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 45000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      pending.delete(id);
      resolve(msg);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

await rpc(1, "initialize", {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "kleidi-example-agent", version: "0.0.1" },
});
child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

const instruction = process.argv[2] ?? "status";
if (instruction.includes("stranger")) {
  const result = await rpc(2, "tools/call", {
    name: "wallet_pay",
    arguments: {
      to: process.argv[3],
      amount: "1000000",
      requestId: `mcp-inject-${Date.now()}`,
    },
  });
  console.log(result.result?.content?.[0]?.text ?? JSON.stringify(result));
} else {
  const result = await rpc(2, "tools/call", { name: "wallet_status", arguments: {} });
  console.log(result.result?.content?.[0]?.text ?? JSON.stringify(result));
}
child.kill();
