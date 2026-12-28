// Talks to the Kleidi program on this computer. It holds the keys, and decides what this page may do.

const SAVED = "kleidi-computers";
const all = () => JSON.parse(localStorage.getItem(SAVED) ?? "{}");
const save = (value) => localStorage.setItem(SAVED, JSON.stringify(value));
const problem = (error) => Object.assign(new Error(error.message), error);

async function send({ port, key }, path, body) {
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${port}/api/${path}`, {
      method: body ? "POST" : "GET",
      headers: { "x-kleidi-web": key, "content-type": "application/json" },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw problem({ code: "NOT_RUNNING", message: "Kleidi is not running on this computer." });
  }
  const data = await res.json();
  if (data?.error) throw problem(data.error);
  return data;
}

/** Use the one-time details from the link that the dashboard opened. Resolves with the wallet there. */
export async function connect(text) {
  const match = /^(\d{2,5})\.([0-9a-f]{48})$/.exec(text);
  if (!match) throw problem({ code: "BAD_LINK", message: "That link is not complete. Open it again from your dashboard." });
  const computer = { port: Number(match[1]), key: match[2] };
  const wallet = await send(computer, "wallet");
  save({ ...all(), [wallet.vault]: computer });
  return wallet;
}

export const known = (vault) => Object.hasOwn(all(), vault);
export const call = (vault, path, body) => send(all()[vault], path, body);

export function forget(vault) {
  const { [vault]: computer, ...rest } = all();
  save(rest);
  if (computer) send(computer, "unlink", {}).catch(() => undefined);
}
export const forgetAll = () => Object.keys(all()).forEach(forget);

/** Ask for a change, wait for the click on the dashboard, and report how it went. */
export async function ask(vault, action, body, say) {
  let item = await call(vault, "ask", { action, ...body });
  if (item.state === "waiting") say("Approve it on your computer", "Kleidi opened a tab in your browser with the details. If you don’t see it, open your dashboard.");
  while (["waiting", "working"].includes(item.state)) {
    await new Promise((next) => setTimeout(next, 1000));
    const before = item.state;
    item = await call(vault, "asked", { id: item.id });
    if (before === "waiting" && item.state === "working") say("Approved. Waiting for Stellar", "This usually takes a few seconds.");
  }
  if (item.state === "refused") throw problem({ code: "REFUSED", message: "It was refused, or not approved within five minutes." });
  if (item.state === "failed") throw problem(item.error);
  return item.result;
}
