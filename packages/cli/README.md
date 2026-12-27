# kleidi

Create and manage a policy-controlled Stellar wallet for an AI agent.

```bash
npx kleidi init
npx kleidi pay <address> 1000000
npx kleidi ui          # open the dashboard
npx kleidi help
```

`init` creates keys in `.secrets`, deploys a vault, adds test XLM, and starts the signer. Keep `.secrets` out of git.

Testnet only. Not audited.
