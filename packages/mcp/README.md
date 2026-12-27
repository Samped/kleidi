# @kleidi/mcp

MCP server that lets an agent check, make, and look up payments. It cannot change limits or read keys.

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

Set `KLEIDI_LOCAL=shop` instead of `KLEIDI_HOME` to try it with a pretend wallet. Allow at least 180 seconds for a tool call. Do not give the agent shell or file access to `.secrets`.

Testnet only. Not audited.
