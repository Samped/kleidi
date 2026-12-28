import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "kleidi ui'")); // a folder name that needs quoting
process.env.KLEIDI_HOME = home;
delete process.env.KLEIDI_DATA_DIR;
const { startUi } = await import("./src/ui.ts");
const { server, token, url, ticketUrl } = await startUi({ port: 0 });
const { port } = server.address();
const base = `http://127.0.0.1:${port}`;
const call = async (path, body, key = token) => {
  const res = await fetch(`${base}/api/${path}`, {
    method: body ? "POST" : "GET",
    headers: { "x-kleidi-ui": key },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
};
const withHost = (host) =>
  new Promise((resolve, reject) => {
    request({ port, host: "127.0.0.1", path: "/", headers: { host } }, (res) => resolve(res.resume().statusCode))
      .on("error", reject)
      .end();
  });

// Who may use it.
assert.equal(url, `${base}/#key=${token}`);
assert.equal(server.address().address, "127.0.0.1");
assert.equal((await call("wallet", undefined, "")).status, 401);
assert.equal((await call("pay", { to: "weather-api", amount: "1", requestId: "x" }, "0".repeat(48))).status, 401);
assert.equal(await withHost("evil.example"), 403);
assert.equal(await withHost(`localhost:${port}`), 200);

// The browser is opened with a ticket, which works once.
const [, ticket] = ticketUrl().split("#open=");
const trade = (value) => fetch(`${base}/api/open`, { method: "POST", body: JSON.stringify({ ticket: value }) });
assert.notEqual(ticket, token);
assert.deepEqual(await (await trade(ticket)).json(), { key: token });
assert.equal((await trade(ticket)).status, 401);
assert.equal((await trade("made-up")).status, 401);

// The page and its files, and nothing else.
const page = await fetch(base);
assert.match(await page.text(), /<title>Kleidi wallet/);
assert.match(page.headers.get("content-security-policy"), /default-src 'none'/);
for (const file of ["app.js", "key.js", "app.css", "icon.svg", "logo.svg", "fonts/geist.woff2", "fonts/geist-mono.woff2"]) {
  assert.equal((await fetch(`${base}/${file}`)).status, 200, file);
}
for (const file of ["../package.json", "%2e%2e/package.json", ".secrets/wallet.json", "fonts"]) {
  assert.equal((await fetch(`${base}/${file}`)).status, 404, file);
}

// The demo wallet follows the rules.
const before = (await call("wallet")).data;
assert.equal(before.mode, "demo");
assert.equal(before.setup.canCreate, true);
assert.equal(before.setup.folder, join(home, ".secrets"));
assert.match(before.setup.cli, /^KLEIDI_HOME='.*'\\''.*' npm run cli --$/);
const chain = (await call("chain")).data;
const paid = await call("pay", { to: "weather-api", amount: "0.5", requestId: "one" });
assert.equal(paid.status, 200, JSON.stringify(paid.data));
const after = (await call("chain")).data;
assert.equal(BigInt(chain.balance) - BigInt(after.balance), 5_000_000n);
assert.notEqual(after.lanes[0].keyHash, chain.lanes[0].keyHash);
const code = async (path, body) => (await call(path, body)).data.error?.code;
assert.equal(await code("pay", { to: "weather-api", amount: "0.5", requestId: "one" }), "ALREADY_PAID");
assert.equal(await code("pay", { to: "stranger", amount: "0.5", requestId: "two" }), "RECIPIENT_NOT_ALLOWED");
assert.equal(await code("check", { to: "weather-api", amount: "6" }), "LIMIT_EXCEEDED");
assert.equal((await call("pay", { to: "weather-api", amount: "0.5" })).status, 400);

// Buying from the demo shop, once.
const buy = { url: `${base}/demo/forecast`, maxPrice: "0.1", requestId: "buy" };
const bought = (await call("fetch", buy)).data;
assert.equal(bought.status, 200);
assert.equal(JSON.parse(bought.body).city, "Lagos");
assert.equal(bought.amount, "1000000");
assert.equal(await code("fetch", { ...buy, maxPrice: "0.05", requestId: "cheap" }), "PRICE_TOO_HIGH");
assert.equal(await code("fetch", buy), "PAYMENT_NOT_ACCEPTED");
await call("demo-freeze", { frozen: true });
assert.equal(await code("pay", { to: "weather-api", amount: "0.5", requestId: "three" }), "FROZEN");
assert.equal((await call("wallet")).data.payments.length, before.payments.length + 2);

// A real wallet takes over as soon as it exists. Its private parts stay out of the page.
const secrets = join(home, ".secrets");
mkdirSync(join(secrets, "signer"), { recursive: true });
writeFileSync(join(secrets, "wallet.json"), JSON.stringify({ setup: { funded: false } }));
assert.equal((await call("wallet")).data.mode, "demo", "a half-made wallet is not shown as ready");
assert.equal((await call("wallet")).data.setup.canCreate, true);
const address = "CDXKUISV5VMUH552IVGMVORKHSFIVJWVW3N556LNKWJUWQQCQLZ5OZSN";
writeFileSync(join(secrets, "signer.token"), "TOP-SECRET-TOKEN");
writeFileSync(join(secrets, "wallet.json"), JSON.stringify({
  network: "testnet", vaultAddress: address, recipients: ["G1"], signerUrl: "http://127.0.0.1:1",
  token: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
}));
const record = { laneId: 0, to: "G1", amount: "5", status: "confirmed", signedEntryXdr: "PRIVATE-ENTRY" };
writeFileSync(join(secrets, "signer", "records.json"), JSON.stringify({
  a: { ...record, requestId: "a", step: 0, nextKeyHash: "aa" },
  b: { ...record, requestId: "b", step: 1, nextKeyHash: "bb", confirmedAt: 5,
    purchase: JSON.stringify({ url: "https://shop.example/x", method: "GET", challenge: "PRIVATE-CHALLENGE" }) },
}));
const real = (await call("wallet")).data;
assert.equal(real.mode, "live");
assert.equal(real.setup.canCreate, false);
assert.match((await call("create", {})).data.error.message, /already has a wallet/);
assert.equal(real.symbol, "USDC");
assert.equal(real.signerOnline, false);
assert.deepEqual(real.payments.map((pay) => [pay.requestId, pay.keyHash, pay.kind]), [["b", "aa", "purchase"], ["a", undefined, "direct"]]);
assert.doesNotMatch(JSON.stringify(real), /PRIVATE|SECRET/);
assert.match((await call("demo-freeze", { frozen: true })).data.error.message, /only the owner/);

// With the usual port taken, another free one is used. A port you ask for is never swapped.
const first = await startUi();
const second = await startUi();
const portOf = (ui) => ui.server.address().port;
assert.notEqual(portOf(first), portOf(second));
assert.ok(second.url.includes(`:${portOf(second)}/`));
await assert.rejects(startUi({ port: portOf(second) }), /is in use; choose another/);
first.server.close();
second.server.close();

server.close();
server.closeAllConnections();
rmSync(home, { recursive: true });
console.log("dashboard checks ok");
