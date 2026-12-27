#!/usr/bin/env node
/** npm install @anthropic-ai/claude-agent-sdk @kleidi/mcp */
import { query } from "@anthropic-ai/claude-agent-sdk";

const task = process.argv[2] ?? "Check that you can pay shop 0.1 XLM, then pay it. Use the request id order-1.";

for await (const message of query({
  prompt: task,
  options: {
    // No built-in tools: a shell or file tool could read the keys in .secrets.
    tools: [],
    settingSources: [],
    strictMcpConfig: true,
    mcpServers: {
      kleidi: {
        command: "npx",
        args: ["--no", "kleidi-mcp"],
        // A pretend wallet that may pay "shop". Remove this line to use the wallet in this folder.
        env: { KLEIDI_LOCAL: "shop" },
        timeout: 180_000,
      },
    },
    allowedTools: ["mcp__kleidi__*"],
    maxTurns: 10,
  },
})) {
  if (message.type === "result") console.log(message.subtype === "success" ? message.result : message.subtype);
}
