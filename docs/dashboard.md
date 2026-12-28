# Dashboard

Watch your balance, payments, keys, and limits, make test payments, and copy code that already has your details in it.

```bash
npx kleidi ui
```

Your browser opens by itself. If it does not, open the link in the terminal. In a clone of this repository, use `npm run ui`.

No wallet yet? The dashboard starts with a demo wallet, so you can look around without keys or internet. Click **Create my wallet** to make your own. It uses test money and the same defaults as `npx kleidi init`: up to 5 XLM per payment, 20 XLM a day, and one new test account it may pay. The keys are saved in `.secrets` in the folder where you started the dashboard. To choose your own limits, run `init` with [options](configuration.md#choices-made-at-setup) instead. To see the demo when you already have a wallet, use `npx kleidi ui --demo`.

| Page | What it does |
| --- | --- |
| Wallet | Balance, money spent in the last 24 hours, payments, and lanes. The big key is drawn from the fingerprint of the one-time key that signs next. It changes after every payment, which we call the Enigma principle |
| Try it | Pays an address or buys from an API, and writes the same thing as code |
| Connect | Setup for AI agents, Node.js, sellers, and unit tests |
| Rules | Edits limits and approved addresses, then gives you the command to run |

## Keep the link private

The link contains a key that lasts until you stop the dashboard. Whoever has it, and can reach your computer, can pay approved addresses within your limits.

Keep the link in the terminal private. Whoever has it can pay, and can change the rules if the owner key is on this computer.

It answers only on your own computer and loads nothing from other sites.

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `--port <port>` | 4747, or any free port if that one is in use | Port to use |
| `--no-open` | off | Do not open the browser |
| `--demo` | off | Use the demo wallet even if you have a real one |

Payments made before the signer recorded times show "Earlier". Restart an older signer to get times for new ones.

## Change the rules

Open **Rules** to change limits and approved addresses, freeze or unfreeze the wallet, add a lane, or replace every payment key. The dashboard signs with the owner and guardian keys in `.secrets`. If you moved those keys to another device, which is safer, the buttons that need them are off. Use the [command line](cli.md) there instead.

## Your online account

The [web app](https://kleidi.vercel.app/app/) gives you the same dashboard in any browser. Log in with your email and the code it sends you.

### Create a wallet online

Choose a wallet password and click **Create my wallet**. There is nothing to install. You can pay, buy from an API, change the rules, and see every receipt, with what you bought, from any device.

- **Your keys are encrypted in your browser** with the wallet password, then saved to your account. Kleidi cannot read them.
- **Save the recovery file.** It opens the wallet if you forget the password. If you lose both, nobody can restore the wallet.
- **Watching needs only your login.** To pay or change something, unlock the wallet with its password. It locks again when you close the page, or after 30 minutes without use.
- Purchases online work with public `https` addresses.

Open **Payments** to pay an address or buy from an API. The same payment is written as a command, as code, and as a message for an AI agent.

### Use your online wallet on a computer

Open **Integrate** to use the same wallet from a terminal, your own code, or an agent such as Claude. Choose how much that computer may spend a day, download the connection file, and run:

```bash
npx kleidi connect ~/Downloads/kleidi-connection-....json
```

This adds a [lane](configuration.md#lanes) to your vault with its own key, budget, and fee account. The website and the computer can pay at the same time.

- **The owner and guardian keys are not in the file.** The computer can only pay addresses you approved, up to its daily budget.
- **Keep the file private,** use it on one computer, and delete it when you are connected.
- **To cut off every computer,** use **Replace the keys** in Controls. Then download new files for the ones you still want.
- Use different request IDs on the website and on each computer. Each one remembers only the payments it made.

### Link a wallet you have

To link a wallet on this computer, click **Link to my online account** in the dashboard. You can also link a vault by its address, to watch it from any device.

| | Linked by address | Linked from your computer |
| --- | --- | --- |
| Balance, payments, receipts, keys, and rules | Yes | Yes |
| Pay, and buy from an API | | Yes |
| Change rules, freeze, add lanes, replace keys | | Yes |

**The keys of a linked wallet never leave your computer.** The website sends each request to the Kleidi program there, so `npx kleidi ui` must be running.

- **Payments within your rules, and freezing,** work straight away.
- **Everything else needs your approval.** Kleidi opens a page on your computer that shows exactly what will change. Click **Approve** or **Refuse**.

Good to know:

- Your browser may ask if the website can reach apps on this computer. Allow it.
- Safari does not allow this connection. Use Chrome, Edge, or Firefox.
- The website shows about a week of payments, because that is how long Stellar's public server keeps them. Your browser remembers the ones it has seen until you log out.
- Everything on a vault is public on Stellar, so anyone who has its address can see it.
