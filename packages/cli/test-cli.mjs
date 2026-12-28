import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Asset, Networks } from "@stellar/stellar-sdk";
import { readAmount, readCoins, showAmount } from "./src/amount.ts";

// Whole numbers stay stroops. Anything with a point or a unit is in coins, of the wallet's own token.
for (const [text, value] of [["1000000", 1_000_000n], ["5", 5n], ["0.1", 1_000_000n], [".5", 5_000_000n], ["5xlm", 50_000_000n], ["1.5 XLM", 15_000_000n], ["1.0", 10_000_000n]]) {
  assert.equal(readAmount(text, "XLM"), value, text);
}
assert.equal(readCoins("20", "XLM"), 200_000_000n);
assert.equal(readCoins("0.5usdc", "USDC"), 5_000_000n);
assert.equal(readAmount("7", null), 7n);
assert.equal(readCoins("7", null), 7n);
for (const [text, coin] of [["1usdc", "XLM"], ["1xlm", "USDC"], ["-1", "XLM"], ["1e3", "XLM"], ["1,5", "XLM"], ["0.00000001", "XLM"], ["", "XLM"], ["abc", "XLM"], ["0.1", null]]) {
  assert.throws(() => readAmount(text, coin), undefined, `${text} ${coin}`);
}
assert.deepEqual([showAmount(1_000_000n, "XLM"), showAmount("50000000", "USDC"), showAmount(3n, null)], ["0.1 XLM", "5 USDC", "3 units"]);

const home = mkdtempSync(join(tmpdir(), "kleidi-cli-"));
process.env.KLEIDI_HOME = home;
delete process.env.KLEIDI_DATA_DIR;
const { addLane, agent, payments } = await import("./src/manage.ts");
const said = [];
const log = console.log;
const listen = (task) => {
  said.length = 0;
  console.log = (text) => said.push(text);
  try {
    task();
  } finally {
    console.log = log;
  }
  return said.join("\n");
};
try {
  assert.throws(() => agent([], home), /no wallet found/);
  mkdirSync(join(home, ".secrets", "signer"), { recursive: true });
  writeFileSync(join(home, ".secrets", "wallet.json"), JSON.stringify({ network: "testnet", token: Asset.native().contractId(Networks.TESTNET) }));

  // Without the owner key, adding a lane is refused before anything is saved.
  const before = readFileSync(join(home, ".secrets", "wallet.json"), "utf8");
  await assert.rejects(() => addLane(["4"]), /owner key is not on this computer/);
  assert.equal(readFileSync(join(home, ".secrets", "wallet.json"), "utf8"), before);
  assert.equal(existsSync(join(home, ".secrets", "fee-payer-4.secret")), false);

  // Agent settings: other servers and settings stay, and a broken file is never replaced.
  const path = join(home, ".mcp.json");
  const saved = () => JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ other: 1, mcpServers: { files: { command: "x" } } }));
  listen(() => agent([], home));
  assert.deepEqual([saved().other, saved().mcpServers.files, saved().mcpServers.kleidi.env], [1, { command: "x" }, { KLEIDI_HOME: home }]);
  listen(() => agent(["--site", "https://a.example/data", "--site", "https://b.example"], home));
  assert.equal(saved().mcpServers.kleidi.env.KLEIDI_FETCH_ORIGINS, "https://a.example,https://b.example");
  listen(() => agent([], home));
  assert.equal(saved().mcpServers.kleidi.env.KLEIDI_FETCH_ORIGINS, "https://a.example,https://b.example", "sites stay");
  assert.throws(() => agent(["--site", "nope"], home), /not a web address/);
  writeFileSync(path, "{ broken");
  assert.throws(() => agent([], home), /not valid JSON/);
  assert.equal(readFileSync(path, "utf8"), "{ broken");

  // Payments, newest first.
  assert.match(listen(() => payments([])), /No payments/);
  const record = (requestId, at, status) => ({ requestId, to: "GSHOP", amount: "1000000", status, laneId: 0, step: 0, confirmedAt: at, signedEntryXdr: "private" });
  writeFileSync(join(home, ".secrets", "signer", "records.json"), JSON.stringify({ a: record("first", 1e12, "confirmed"), b: record("second", 2e12, "failed") }));
  const list = listen(() => payments([]));
  assert.match(list, /0\.1 XLM +not paid +GSHOP +second\n.*0\.1 XLM +paid +GSHOP +first/);
  assert.match(listen(() => payments(["--limit", "1"])), /1 more/);
  const json = listen(() => payments(["--json"]));
  assert.deepEqual([JSON.parse(json).length, json.includes("private")], [2, false]);
  assert.throws(() => payments(["--limit", "0"]), /above zero/);
} finally {
  rmSync(home, { recursive: true, force: true });
}
log("command line checks ok");
