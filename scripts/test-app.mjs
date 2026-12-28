/** The web app reads vaults without the Stellar SDK, so check its own encoding against the SDK's. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { Address, Contract, Keypair, StrKey, xdr } from "@stellar/stellar-sdk";
import { isPublic, relay } from "../api/relay.js";
import { buildEngine } from "./engine.mjs";
import { balanceKey, contractBytes, readProof, readTransfer, readVault, vaultKey, windows } from "../site/app/chain.js";

const vault = StrKey.encodeContract(Buffer.alloc(32, 7));
const token = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const person = Keypair.random().publicKey();

// Addresses, including typing mistakes in every position.
for (let i = 0; i < 50; i++) {
  const bytes = createHash("sha256").update(`${i}`).digest();
  const address = StrKey.encodeContract(bytes);
  assert.deepEqual(contractBytes(address), [...bytes]);
  const at = 1 + i;
  assert.equal(contractBytes(address.slice(0, at) + (address[at] === "A" ? "B" : "A") + address.slice(at + 1)), null);
}
for (const bad of ["", "C", person, vault.toLowerCase(), `${vault}A`]) assert.equal(contractBytes(bad), null);

// The names of stored values.
assert.equal(vaultKey(vault), new Contract(vault).getFootprint().toXDR("base64"));
const footprint = xdr.LedgerKey.fromXDR(balanceKey(token, vault), "base64");
assert.equal(footprint.toXDR("base64"), balanceKey(token, vault));
const balanceName = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Balance"), new Address(vault).toScVal()]).toXDR("hex");
// Type 6 is contract data. Then the contract, the name, and 1 for "persistent".
assert.equal(footprint.toXDR("hex"), `00000006${new Address(token).toScAddress().toXDR("hex")}${balanceName}00000001`);

// A vault, with both ways spending has been stored.
const now = Date.UTC(2026, 11, 28, 12);
const hour = now / 3_600_000;
const symbol = (name) => ({ symbol: name });
const map = (fields) => ({ map: Object.entries(fields).map(([key, val]) => ({ key: symbol(key), val })) });
const packed = (list) => ({ bytes: list.map(([at, amount]) => at.toString(16).padStart(8, "0") + amount.toString(16).padStart(32, "0")).join("") });
const entry = (buckets, extra = {}) => ({ dataJson: { contract_data: { val: { contract_instance: { storage: [
  ...Object.entries({
    Token: { address: token }, Frozen: { bool: false }, MaxPayment: { i128: "50000000" }, DailyLimit: { i128: "200000000" },
    Guardians: { vec: [{ bytes: "aa" }, { bytes: "bb" }, { bytes: "cc" }] }, Recipients: { vec: [{ address: person }] },
    RecoveryDelay: { u64: "15" }, Buckets: buckets, ...extra,
  }).map(([name, val]) => ({ key: { vec: [symbol(name)] }, val })),
  { key: { vec: [symbol("Lane"), { u32: 1 }] }, val: map({ budget: { i128: "9" }, key_hash: { bytes: "02" }, spent: { i128: "5" }, spent_day: { u64: "1" }, step: { u64: "0" } }) },
  { key: { vec: [symbol("Lane"), { u32: 0 }] }, val: map({ budget: { i128: "9" }, key_hash: { bytes: "01" }, spent: { i128: "4" }, spent_day: { u64: `${Math.floor(hour / 24)}` }, step: { u64: "3" } }) },
] } } } } });
const spending = [[hour, 5], [hour - 24, 7], [hour - 25, 100], [0, 0]];
for (const buckets of [packed(spending), { vec: spending.map(([at, amount]) => map({ hour: { u64: `${at}` }, amount: { i128: `${amount}` } })) }]) {
  const read = readVault(entry(buckets), now);
  assert.equal(read.spent, 12n, "24 hours back counts, 25 does not");
  assert.deepEqual([read.symbol, read.frozen, read.maxPayment, read.guardians, read.recipients], ["XLM", false, 50_000_000n, 3, [person]]);
  assert.deepEqual(read.lanes.map((lane) => [lane.id, lane.step, lane.keyHash, lane.spentToday]), [[0, 3, "01", 4n], [1, 0, "02", 0n]]);
  assert.equal(read.recoveryReady, null);
}
assert.equal(readVault(entry(packed([]), { Recovery: map({ ready_time: { u64: "60" } }) }), now).recoveryReady, 60_000);
assert.throws(() => readVault({ dataJson: {} }), { code: "NOT_A_VAULT" });

// Payments in and out, and the key that signed.
const event = (from, to, valueJson) => ({ id: "1", txHash: "ab", ledger: 9, ledgerClosedAt: "2026-12-28T12:00:00Z", valueJson, topicJson: [symbol("transfer"), { address: from }, { address: to }, { string: "native" }] });
assert.deepEqual(readTransfer(event(vault, person, { i128: "25" }), vault), { id: "1", hash: "ab", out: true, from: vault, to: person, amount: "25", at: now, ledger: 9 });
assert.equal(readTransfer(event(person, vault, map({ amount: { i128: "30" }, to_muxed_id: { u64: "1" } })), vault).amount, "30");
assert.equal(readTransfer(event(person, vault, { i128: "1" }), vault).out, false);
const publicKey = "0a1b2c";
const signed = { address: vault, signature: map({ lane_id: { u32: 2 }, public_key: { bytes: publicKey }, next_key_hash: { bytes: "ff" } }) };
const inner = (credentials) => ({ tx: { tx: { source_account: person, operations: [{ body: { invoke_host_function: { auth: [{ credentials: "source_account" }, { credentials }] } } }] } } });
const keyHash = createHash("sha256").update(Buffer.from(publicKey, "hex")).digest("hex");
for (const envelopeJson of [inner({ address: signed }), inner({ address_v2: signed }), { tx_fee_bump: { tx: { inner_tx: inner({ address_v2: signed }) } } }]) {
  assert.deepEqual(await readProof({ envelopeJson, resultJson: { fee_charged: "7" } }, vault), { payer: person, fee: "7", lane: 2, keyHash, nextKeyHash: "ff" });
}
assert.equal((await readProof({ envelopeJson: inner({ address: { ...signed, address: token } }), resultJson: { fee_charged: "7" } }, vault)).keyHash, undefined, "another contract's key is not this vault's");

// Searches cover every ledger once.
const parts = windows(100, 25_000);
assert.equal(parts[0][1], 25_000);
assert.equal(parts.at(-1)[0], 100);
for (let i = 1; i < parts.length; i++) assert.equal(parts[i][1], parts[i - 1][0] - 1);
assert.ok(parts.every(([from, to]) => to - from < 10_000));

// Online wallets: only the right key, for the right wallet, opens them, and any change is noticed.
const storage = new Map();
globalThis.localStorage = { getItem: (name) => storage.get(name) ?? null, setItem: (name, value) => storage.set(name, value), removeItem: (name) => storage.delete(name) };
globalThis.location = { hostname: "localhost", href: "http://localhost/app/" };
const { passwordProblem, seal, unseal } = await import("../site/app/online.js");
const lockKey = () => crypto.subtle.importKey("raw", crypto.getRandomValues(new Uint8Array(32)), "AES-GCM", false, ["encrypt", "decrypt"]);
const [right, wrong] = [await lockKey(), await lockKey()];
const secret = new TextEncoder().encode("owner.seed ".repeat(10_000));
const locked = await seal(right, "kleidi:1:data", secret);
assert.deepEqual(await unseal(right, "kleidi:1:data", locked), secret);
assert.notEqual(await seal(right, "kleidi:1:data", secret), locked);
const damaged = `${locked.slice(0, 40)}${locked[40] === "A" ? "B" : "A"}${locked.slice(41)}`;
for (const attempt of [[wrong, "kleidi:1:data", locked], [right, "kleidi:2:data", locked], [right, "kleidi:1:data", damaged]]) await assert.rejects(unseal(...attempt));
assert.ok(passwordProblem("short", "short") && passwordProblem("aaaaaaaaaaaa", "aaaaaaaaaaaa") && passwordProblem("a good long one", "another"));
assert.equal(passwordProblem("a good long one", "a good long one"), "");

// The wallet can be bundled for the browser.
assert.ok((await buildEngine()).length > 100_000);

// The relay needs a login, and reaches only the open internet.
for (const ip of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "192.168.1.1", "::1", "::ffff:10.0.0.1", "fd00::1", "fe80::1", "2002:7f00:1::"]) assert.equal(isPublic(ip), false, ip);
for (const ip of ["1.1.1.1", "2606:4700:4700::1111"]) assert.equal(isPublic(ip), true, ip);
const listen = async (handler) => {
  const server = createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  return [server, `http://127.0.0.1:${server.address().port}/`];
};
let seen;
const [shop, shopUrl] = await listen((req, res) => { seen = req.headers; res.writeHead(402, { "payment-required": "terms", "set-cookie": "a=b" }).end("pay me"); });
const check = async (login) => login === "Bearer good";
const [strict, strictUrl] = await listen(relay({ check }));
const [local, localUrl] = await listen(relay({ check, allowLocal: true }));
const askRelay = async (to, url, headers = {}, login = "good") => {
  const res = await fetch(to, { method: "POST", headers: { authorization: `Bearer ${login}` }, body: JSON.stringify({ url, headers }) });
  return { status: res.status, ...(await res.json()), http: res.status };
};
assert.equal((await askRelay(strictUrl, "https://example.com", {}, "bad")).http, 401);
for (const url of [shopUrl, "https://127.0.0.1/", "https://[::1]/", "https://2130706433/", "https://localhost/", "https://example.com:8443/", "file:///etc/passwd", "nope"]) {
  assert.equal((await askRelay(strictUrl, url)).http, 400, url);
}
const bought = await askRelay(localUrl, shopUrl, { "payment-signature": "signed", authorization: "secret", cookie: "secret" });
assert.deepEqual([bought.status, bought.headers, Buffer.from(bought.body, "base64").toString()], [402, { "payment-required": "terms" }, "pay me"]);
assert.deepEqual([seen["payment-signature"], seen.authorization, seen.cookie], ["signed", undefined, undefined]);
for (const server of [shop, strict, local]) server.close();

console.log("web app checks ok");
