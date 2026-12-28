// Reads a vault straight from Stellar. There is no Kleidi server, and nothing here can sign or pay.

const RPC = "https://soroban-testnet.stellar.org";
const TOKENS = {
  CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC: "XLM",
  CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA: "USDC",
};
/** The server looks through at most 10,000 ledgers in one request. */
const WINDOW = 9_999;
const PAGE = 200;

const problem = (code, message) => Object.assign(new Error(message), { code });

// ---------- addresses and keys ----------

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** The 32 bytes inside a contract address, or null if it has a typing mistake. */
export function contractBytes(address) {
  if (!/^C[A-Z2-7]{55}$/.test(address)) return null;
  const bytes = [];
  let bits = 0;
  let value = 0;
  for (const char of address) {
    value = (value << 5) | ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 255);
      value &= (1 << bits) - 1;
    }
  }
  let crc = 0;
  for (const byte of bytes.slice(0, 33)) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
  }
  return bytes[0] === 2 << 3 && bytes[33] === (crc & 255) && bytes[34] === crc >> 8 ? bytes.slice(1, 33) : null;
}

const base64 = (bytes) => btoa(String.fromCharCode(...bytes));
const u32 = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const symbolVal = (name) => {
  const text = [...new TextEncoder().encode(name)];
  return [...u32(15), ...u32(text.length), ...text, ...Array((4 - (text.length % 4)) % 4).fill(0)];
};
const addressVal = (address) => [...u32(18), ...u32(1), ...contractBytes(address)];
/** The name of a stored value, as the server wants it. */
const ledgerKey = (contract, key) => base64([...u32(6), ...u32(1), ...contractBytes(contract), ...key, ...u32(1)]);
export const vaultKey = (vault) => ledgerKey(vault, u32(20));
export const balanceKey = (token, vault) =>
  ledgerKey(token, [...u32(16), ...u32(1), ...u32(2), ...symbolVal("Balance"), ...addressVal(vault)]);

// ---------- talking to Stellar ----------

async function rpc(method, params) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(RPC, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {}
    if (res?.ok) {
      const { result, error } = await res.json();
      if (error) throw problem("RPC", error.message);
      return result;
    }
    if (attempt === 2) throw problem("OFFLINE", "Stellar did not answer.");
    await new Promise((again) => setTimeout(again, 700 * 2 ** attempt));
  }
}

/** Do the work a few at a time, so the public server is not flooded. */
export async function inTurn(items, work, width = 4) {
  const queue = [...items];
  await Promise.all(Array.from({ length: width }, async () => {
    while (queue.length) await work(queue.shift());
  }));
}

// ---------- the vault ----------

const plain = (val) => {
  if (val === "void") return null;
  const [[type, value]] = Object.entries(val);
  if (type === "vec") return value.map(plain);
  if (type === "map") return Object.fromEntries(value.map((item) => [plain(item.key), plain(item.val)]));
  return /^[iu](64|128)$/.test(type) ? BigInt(value) : value;
};

function buckets(stored) {
  // The first vaults kept a list. Later ones pack each hour into 20 bytes.
  if (Array.isArray(stored)) return stored.map(({ hour, amount }) => ({ hour: Number(hour), amount }));
  return (stored?.match(/.{40}/g) ?? []).map((hex) => ({ hour: parseInt(hex.slice(0, 8), 16), amount: BigInt(`0x${hex.slice(8)}`) }));
}

/** Turn the vault's stored data into what the page shows. */
export function readVault(entry, now = Date.now()) {
  const storage = entry?.dataJson?.contract_data?.val?.contract_instance?.storage ?? [];
  const lanes = [];
  const saved = {};
  for (const { key, val } of storage) {
    const [name, id] = [plain(key)].flat();
    if (name === "Lane") lanes.push({ id, ...plain(val) });
    else saved[name] = plain(val);
  }
  if (!lanes.length || !saved.Token || saved.DailyLimit === undefined || !saved.Guardians) {
    throw problem("NOT_A_VAULT", "That address is not a Kleidi vault.");
  }
  const hour = Math.floor(now / 3_600_000);
  const day = Math.floor(now / 86_400_000);
  return {
    token: saved.Token,
    symbol: TOKENS[saved.Token] ?? null,
    frozen: saved.Frozen,
    maxPayment: saved.MaxPayment,
    dailyLimit: saved.DailyLimit,
    spent: buckets(saved.Buckets).reduce((sum, item) => (item.hour + 24 >= hour && item.hour <= hour ? sum + item.amount : sum), 0n),
    recipients: saved.Recipients,
    pool: saved.Pool ?? null,
    guardians: saved.Guardians.length,
    recoveryDelay: Number(saved.RecoveryDelay),
    recoveryReady: saved.Recovery ? Number(saved.Recovery.ready_time) * 1000 : null,
    lanes: lanes.sort((a, b) => a.id - b.id).map((lane) => ({
      id: lane.id,
      step: Number(lane.step),
      keyHash: lane.key_hash,
      budget: lane.budget,
      spentToday: Number(lane.spent_day) === day ? lane.spent : 0n,
    })),
  };
}

export async function loadVault(address) {
  const read = async (key) => (await rpc("getLedgerEntries", { keys: [key], xdrFormat: "json" })).entries?.[0];
  const entry = await read(vaultKey(address));
  if (!entry) throw problem("NOT_FOUND", "There is no vault at that address on Stellar testnet.");
  const vault = readVault(entry);
  const balance = await read(balanceKey(vault.token, address));
  return { ...vault, address, balance: balance ? plain(balance.dataJson.contract_data.val).amount : 0n };
}

// ---------- payments ----------

/** One transfer in or out of the vault. */
export function readTransfer(event, vault) {
  const [, from, to] = event.topicJson.map((topic) => topic.address);
  const value = plain(event.valueJson);
  return {
    id: event.id,
    hash: event.txHash,
    out: from === vault,
    from,
    to,
    amount: String(typeof value === "object" ? value.amount : value),
    at: Date.parse(event.ledgerClosedAt),
    ledger: event.ledger,
  };
}

/** Which ledgers can still be asked about. The public server keeps about a week. */
export async function range() {
  const health = await rpc("getHealth");
  return { oldest: health.oldestLedger + 20, latest: health.latestLedger };
}

/** Cut a stretch of ledgers into searches the server accepts, newest first. */
export function windows(from, to, size = WINDOW) {
  const parts = [];
  for (let end = to; end >= from; end -= size) parts.push([Math.max(from, end - size + 1), end]);
  return parts;
}

/** Find every transfer in one stretch of ledgers, both ends included. */
export async function findTransfers(vault, from, to) {
  const transfer = base64(symbolVal("transfer"));
  const self = base64(addressVal(vault.address));
  const filters = [{ type: "contract", contractIds: [vault.token], topics: [[transfer, self, "**"], [transfer, "*", self, "**"]] }];
  const found = [];
  let cursor;
  try {
    for (;;) {
      const { events, cursor: next } = await rpc("getEvents", {
        ...(cursor ? {} : { startLedger: from, endLedger: to + 1 }),
        filters,
        xdrFormat: "json",
        pagination: { limit: PAGE, cursor },
      });
      const inside = events.filter((event) => event.ledger <= to);
      found.push(...inside.map((event) => readTransfer(event, vault.address)));
      if (events.length < PAGE || inside.length < events.length) return found;
      cursor = next;
    }
  } catch (err) {
    // A busy server refuses long searches. Ask for less at a time.
    if (err.code !== "RPC" || to - from < 500) throw err;
    const middle = Math.floor((from + to) / 2);
    const newer = await findTransfers(vault, middle + 1, to);
    return [...newer, ...(await findTransfers(vault, from, middle))];
  }
}

/** What the transaction says about the one-time key that signed for this vault. */
export async function readProof(tx, vault) {
  const envelope = tx.envelopeJson.tx_fee_bump?.tx.inner_tx ?? tx.envelopeJson;
  const inner = envelope.tx.tx;
  const proof = { payer: inner.source_account, fee: tx.resultJson.fee_charged };
  for (const operation of inner.operations) {
    for (const { credentials } of operation.body.invoke_host_function?.auth ?? []) {
      const signed = Object.values(credentials).find((item) => item?.address === vault);
      if (!signed?.signature?.map) continue;
      const fields = plain(signed.signature);
      const key = Uint8Array.from(fields.public_key.match(/../g), (pair) => parseInt(pair, 16));
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", key));
      proof.lane = fields.lane_id;
      proof.keyHash = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      proof.nextKeyHash = fields.next_key_hash;
    }
  }
  return proof;
}

export async function loadProof(hash, vault) {
  const tx = await rpc("getTransaction", { hash, xdrFormat: "json" });
  if (tx.status !== "SUCCESS") throw problem("TOO_OLD", "Stellar's public server no longer has the details of this payment.");
  return readProof(tx, vault);
}
