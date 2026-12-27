#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod/v4";
import { Kleidi, LocalKleidi } from "@kleidi/sdk";

// KLEIDI_LOCAL=shop,bookstore starts a pretend wallet that may pay those names.
const localRecipients = process.env.KLEIDI_LOCAL?.split(",").map((name) => name.trim());
const local = localRecipients ? new LocalKleidi({ recipients: localRecipients }) : null;

async function wallet(): Promise<Kleidi | LocalKleidi> {
  return local ?? Kleidi.load();
}

function failure(err: any) {
  const body = { error: err.code ?? "UNKNOWN", message: err.message, hint: err.hint };
  return { content: [{ type: "text" as const, text: json(body) }], isError: true };
}

function json(value: unknown) {
  return JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v));
}

const amount = z
  .string()
  .regex(/^\d+$/)
  .describe("Whole number of stroops. 10000000 stroops is 1 XLM, so 0.1 XLM is 1000000.");

function createServer() {
  const server = new McpServer({ name: "kleidi", version: "0.1.0" });

  server.registerTool(
    "wallet_status",
    { description: "Read vault balance, step, limits, and freeze state. No keys.", inputSchema: z.object({}) },
    async () => {
      try {
        const w = await wallet();
        return { content: [{ type: "text", text: json(await w.status()) }] };
      } catch (err: any) {
        return failure(err);
      }
    },
  );

  server.registerTool(
    "wallet_check",
    {
      description: "Dry-run a payment against vault policy.",
      inputSchema: z.object({ to: z.string(), amount }),
    },
    async ({ to, amount }) => {
      try {
        const w = await wallet();
        const result = await w.check({ to, amount: BigInt(amount) });
        return { content: [{ type: "text", text: json(result) }] };
      } catch (err: any) {
        return failure(err);
      }
    },
  );

  server.registerTool(
    "wallet_pay",
    {
      description: "Pay an approved recipient from the vault. Cannot change policy or export keys.",
      inputSchema: z.object({
        to: z.string(),
        amount,
        requestId: z
          .string()
          .describe("Your own id for this payment. Reuse it when retrying, so it is never paid twice."),
      }),
    },
    async ({ to, amount, requestId }) => {
      try {
        const w = await wallet();
        const result = await w.pay({ to, amount: BigInt(amount), requestId });
        return { content: [{ type: "text", text: json(result) }] };
      } catch (err: any) {
        return failure(err);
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
      try {
        const w = await wallet();
        return { content: [{ type: "text", text: json(await w.receipt(requestId)) }] };
      } catch (err: any) {
        return failure(err);
      }
    },
  );

  return server;
}

serveStdio(() => createServer());
console.error("kleidi mcp server listening on stdio");
