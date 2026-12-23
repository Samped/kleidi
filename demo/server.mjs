#!/usr/bin/env node
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  client,
  conflictFreeze,
  guardianRecover,
  jsonSafe,
  loadState,
  stealOldKey,
} from "../scripts/demo-ops.mjs";
import { approvedAgentGetsData, unapprovedAgentRefused } from "../scripts/passport-demo.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(root, "demo", "index.html"), "utf8");

createServer(async (req, res) => {
  try {
    if (req.url === "/" || req.url === "/index.html") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html);
      return;
    }
    const action = (req.url ?? "").replace("/api/", "");
    const state = loadState();
    const wallet = await client();
    let body;
    if (action === "status") {
      body = jsonSafe(await wallet.status());
    } else if (action === "pay") {
      const before = jsonSafe(await wallet.status());
      const paid = await wallet.pay({
        to: state.recipient,
        amount: 1000000n,
        requestId: `demo-${Date.now()}`,
      });
      const after = jsonSafe(await wallet.status());
      body = {
        paid: true,
        hash: paid.hash,
        stepBefore: before.lane0_step,
        stepAfter: after.lane0_step,
        status: after,
      };
    } else if (action === "steal") {
      body = await stealOldKey();
    } else if (action === "stranger") {
      try {
        await wallet.pay({
          to: "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H",
          amount: 1000000n,
          requestId: `stranger-${Date.now()}`,
        });
        body = { unexpected: true };
      } catch (err) {
        body = { rejected: true, code: err.code, message: String(err.message) };
      }
    } else if (action === "freeze") {
      body = await conflictFreeze();
    } else if (action === "passport") {
      body = await approvedAgentGetsData();
    } else if (action === "unapproved") {
      body = await unapprovedAgentRefused();
    } else if (action === "recover") {
      const recovered = await guardianRecover();
      const paid = await wallet.pay({
        to: state.recipient,
        amount: 1000000n,
        requestId: `demo-recover-${Date.now()}`,
      });
      body = {
        ...recovered,
        paidAgain: { hash: paid.hash, status: jsonSafe(await wallet.status()) },
      };
    } else {
      body = { error: `unknown action ${action}` };
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body, null, 2));
  } catch (err) {
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: String(err.message ?? err) }, null, 2));
  }
}).listen(8788, "127.0.0.1", () => {
  console.error("demo listening on http://127.0.0.1:8788");
});
