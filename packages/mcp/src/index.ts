import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod/v4";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Kleidi } from "../../sdk/src/index.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");

function wallet() {
  const state = JSON.parse(readFileSync(join(root, ".secrets", "wallet.json"), "utf8"));
  return Kleidi.create({
    vaultAddress: state.vaultAddress,
    token: state.token,
    signerUrl: state.signerUrl ?? "http://127.0.0.1:8787",
    signerToken: readFileSync(join(root, ".secrets", "signer.token"), "utf8").trim(),
    feePayerSecret: readFileSync(join(root, ".secrets", "fee-payer.secret"), "utf8").trim(),
    recipients: state.recipients ?? [state.recipient],
    poolAddress: state.poolAddress,
    passportAddress: state.passportAddress,
  });
}

function json(value: unknown) {
  return JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v));
}

function createServer() {
  const server = new McpServer({ name: "kleidi", version: "0.1.0" });

  server.registerTool(
    "wallet_status",
    { description: "Read vault balance, step, limits, and freeze state. No keys.", inputSchema: z.object({}) },
    async () => {
      const w = await wallet();
      return { content: [{ type: "text", text: json(await w.status()) }] };
    },
  );

  server.registerTool(
    "wallet_check",
    {
      description: "Dry-run a payment against vault policy.",
      inputSchema: z.object({ to: z.string(), amount: z.string() }),
    },
    async ({ to, amount }) => {
      try {
        const w = await wallet();
        const result = await w.check({ to, amount: BigInt(amount) });
        return { content: [{ type: "text", text: json(result) }] };
      } catch (err: any) {
        return { content: [{ type: "text", text: json({ error: err.code, message: err.message }) }] };
      }
    },
  );

  server.registerTool(
    "wallet_pay",
    {
      description: "Pay an approved recipient from the vault. Cannot change policy or export keys.",
      inputSchema: z.object({ to: z.string(), amount: z.string(), requestId: z.string() }),
    },
    async ({ to, amount, requestId }) => {
      try {
        const w = await wallet();
        const result = await w.pay({ to, amount: BigInt(amount), requestId });
        return { content: [{ type: "text", text: json(result) }] };
      } catch (err: any) {
        return { content: [{ type: "text", text: json({ error: err.code, message: err.message }) }] };
      }
    },
  );

  server.registerTool(
    "wallet_receipt",
    {
      description: "Read a stored payment receipt. A receipt is not proof of delivery.",
      inputSchema: z.object({ requestId: z.string() }),
    },
    async ({ requestId }) => {
      const w = await wallet();
      return { content: [{ type: "text", text: json(await w.receipt(requestId)) }] };
    },
  );

  return server;
}

serveStdio(() => createServer());
console.error("kleidi mcp server listening on stdio");
