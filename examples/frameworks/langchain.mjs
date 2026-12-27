#!/usr/bin/env node
/** npm install langchain @langchain/mcp-adapters @langchain/anthropic @kleidi/mcp */
import { MCPAdapter } from "@langchain/mcp-adapters";
import { createAgent } from "langchain";

const task = process.argv[2] ?? "Check that you can pay shop 0.1 XLM, then pay it. Use the request id order-1.";

const adapter = new MCPAdapter({
  servers: {
    kleidi: {
      command: "npx",
      args: ["--no", "kleidi-mcp"],
      // A pretend wallet that may pay "shop". Remove this line to use the wallet in this folder.
      env: { KLEIDI_LOCAL: "shop" },
      defaultToolTimeout: 180_000,
    },
  },
});

try {
  const agent = createAgent({
    model: process.env.MODEL ?? "anthropic:claude-sonnet-5-6",
    tools: await adapter.listTools(),
    systemPrompt: "Pay only what the user asks for. When you retry a payment, keep its requestId.",
  });
  const result = await agent.invoke({ messages: [{ role: "user", content: task }] });
  console.log(result.messages.at(-1)?.content);
} finally {
  await adapter.close();
}
