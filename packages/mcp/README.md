<p align="center"><a href="https://github.com/Samped/kleidi"><img src="https://raw.githubusercontent.com/Samped/kleidi/main/site/logo-light.svg" alt="Kleidi" width="260"></a></p>

# @kleidi/mcp

**Give an AI agent a wallet it can use but not control.**

An MCP server for Claude, OpenAI, LangChain, Vercel AI, and any other MCP client. The agent can check, make, and look up payments. It has no tool to change limits or read keys, and a smart contract on Stellar enforces the limits.

## Install

You need Node.js 22 or newer. In your project folder, create a wallet and add the server:

```bash
npm pkg set overrides.axios=1.23.0
npm install kleidi @kleidi/mcp
npx kleidi init
```

Most clients accept this configuration. For Claude Code, save it as `.mcp.json`:

```json
{
  "mcpServers": {
    "kleidi": {
      "command": "npx",
      "args": ["--no", "kleidi-mcp"],
      "env": { "KLEIDI_HOME": "/folder/with/your/wallet" }
    }
  }
}
```

To try it with a pretend wallet, set `KLEIDI_LOCAL` to `shop` instead of setting `KLEIDI_HOME`.

## Tools

| Tool | What it does |
| --- | --- |
| `wallet_status` | Shows the balance and limits |
| `wallet_check` | Tests a payment without making it |
| `wallet_pay` | Pays an approved address |
| `wallet_receipt` | Looks up a payment |
| `wallet_fetch` | Buys from sites you list in `KLEIDI_FETCH_ORIGINS`. Off by default |

## Before you use it

- **Do not give the agent shell or file access to `.secrets`.** It could read your keys, including the owner key.
- Allow at least 180 seconds for a tool call. Most payments take 5 to 15.

[Agent guide](https://github.com/Samped/kleidi/blob/main/docs/agents.md) · [Complete examples](https://github.com/Samped/kleidi/tree/main/examples/frameworks) · [Source code](https://github.com/Samped/kleidi)

## Status

Version 0.1 is a testnet preview. It has not been independently audited and refuses to run on mainnet, so use it with test money only. See [Security](https://github.com/Samped/kleidi/blob/main/SECURITY.md).

## License

MIT
