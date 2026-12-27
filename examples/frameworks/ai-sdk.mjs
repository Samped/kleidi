#!/usr/bin/env node
/** npm install ai @ai-sdk/mcp @ai-sdk/anthropic @kleidi/mcp */
import { anthropic } from "@ai-sdk/anthropic";
import { createMCPClient } from "@ai-sdk/mcp";
import { StdioMCPTransport } from "@ai-sdk/mcp/mcp-stdio";
import { generateText, isStepCount } from "ai";

const task = process.argv[2] ?? "Check that you can pay shop 0.1 XLM, then pay it. Use the request id order-1.";

const wallet = await createMCPClient({
  transport: new StdioMCPTransport({
    command: "npx",
    args: ["--no", "kleidi-mcp"],
    // A pretend wallet that may pay "shop". Remove this line to use the wallet in this folder.
    env: { KLEIDI_LOCAL: "shop" },
  }),
});

try {
  const { text } = await generateText({
    model: anthropic(process.env.MODEL ?? "claude-sonnet-5-6"),
    system: "Pay only what the user asks for. When you retry a payment, keep its requestId.",
    prompt: task,
    tools: await wallet.tools(),
    stopWhen: isStepCount(10),
  });
  console.log(text);
} finally {
  await wallet.close();
}
