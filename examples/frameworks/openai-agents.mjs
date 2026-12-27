#!/usr/bin/env node
/** npm install @openai/agents @kleidi/mcp */
import { Agent, MCPServerStdio, run } from "@openai/agents";

const task = process.argv[2] ?? "Check that you can pay shop 0.1 XLM, then pay it. Use the request id order-1.";

const wallet = new MCPServerStdio({
  name: "kleidi",
  command: "npx",
  args: ["--no", "kleidi-mcp"],
  // A pretend wallet that may pay "shop". Remove this line to use the wallet in this folder.
  env: { KLEIDI_LOCAL: "shop" },
  // The default is 5 seconds, which is shorter than a payment.
  clientSessionTimeoutSeconds: 180,
});

await wallet.connect();
try {
  const agent = new Agent({
    name: "Buyer",
    instructions: "Pay only what the user asks for. When you retry a payment, keep its requestId.",
    mcpServers: [wallet],
  });
  const result = await run(agent, task);
  console.log(result.finalOutput);
} finally {
  await wallet.close();
}
