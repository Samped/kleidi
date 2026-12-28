# Connect an agent

`@kleidi/mcp` gives any MCP-capable agent four tools: `wallet_status`, `wallet_check`, `wallet_pay`, and `wallet_receipt`. You can add `wallet_fetch`, which [buys from sites you list](x402.md#let-an-agent-buy-through-mcp). There is no tool to change limits, recover the wallet, or read keys.

First [create a wallet](quickstart.md), [connect your online wallet](dashboard.md#use-your-online-wallet-on-a-computer), or use the pretend one that these examples start with. Then, in the same folder:

```bash
npm init -y && npm pkg set overrides.axios=1.23.0
npm install @kleidi/mcp
```

## Keep keys away from the agent

The tools never return keys, but `.secrets` is an ordinary folder. **An agent that can run commands or read files on the same machine can read it, including the owner key.** Before the wallet matters to you:

- Give the agent only the wallet tools, as the examples below do.
- If it needs a shell or file access, run it under another system user or in a container that cannot see `.secrets`.
- Use an [online wallet](dashboard.md#use-your-online-wallet-on-a-computer). The computer then gets one payment key and never the owner key.
- Or move `owner.seed` and the `guardian*.seed` files to other devices. Payments do not need them. Owner commands such as `limits --daily-limit`, `allow`, and `recover` do, so run those where the seeds are.

The vault's recipient list and limits are enforced on chain. Set them to what you could afford to lose if the agent is tricked.

## Frameworks

Each file is a complete agent. They start with a pretend wallet, so you can try them with only a model API key.

| Framework | Example |
| --- | --- |
| Claude Agent SDK | [claude-agent-sdk.mjs](../examples/frameworks/claude-agent-sdk.mjs) |
| OpenAI Agents SDK | [openai-agents.mjs](../examples/frameworks/openai-agents.mjs) |
| LangChain | [langchain.mjs](../examples/frameworks/langchain.mjs) |
| Vercel AI SDK | [ai-sdk.mjs](../examples/frameworks/ai-sdk.mjs) |

To use your real testnet wallet, start the signer with `npx kleidi start`, remove the `KLEIDI_LOCAL` line, and run the example in the folder that holds `.secrets`. To run it elsewhere, replace that line with `env: { KLEIDI_HOME: "/path/to/my-agent" }`.

## Claude Code and other MCP clients

For Claude Code, run this in your project folder. It writes `.mcp.json` for you:

```bash
npx kleidi agent
```

Most clients accept the same configuration:

```json
{
  "mcpServers": {
    "kleidi": {
      "command": "npx",
      "args": ["--no", "kleidi-mcp"],
      "env": { "KLEIDI_HOME": "/path/to/my-agent" }
    }
  }
}
```

Keep `--no`. It makes `npx` run the copy you installed and never download a package with that name.

Claude Code can run commands and read files, so the warning above applies to it.

## Two settings that matter

**Allow enough time.** A payment usually takes 5 to 15 seconds and can take two minutes on a busy network. Some frameworks stop waiting sooner. The OpenAI Agents SDK stops after 5 seconds unless you raise it, and the payment can still go through after that. Allow 180 seconds.

**Keep the request id.** Tell the agent to reuse the same `requestId` when it retries. The wallet then refuses to pay twice. Two different ids are two payments.

## Without MCP

Wrap the SDK in your framework's own tool format:

```js
import { Kleidi } from "@kleidi/sdk";

const wallet = await Kleidi.load();

export async function payTool({ to, amount, requestId }) {
  try {
    return await wallet.pay({ to, amount: BigInt(amount), requestId });
  } catch (err) {
    // Hand the agent something it can act on.
    return { error: err.code, message: err.message, hint: err.hint };
  }
}
```
