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

// The owner lists the sites the agent may buy from, for example https://api.example.com.
// Without the list there is no fetch tool, so the agent cannot use this server to reach
// other machines on your network.
const origins = (process.env.KLEIDI_FETCH_ORIGINS ?? "")
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean)
  .map((item) => new URL(item).origin);
const MAX_BODY = 200_000;

function failure(err: any) {
  const body = { error: err.code ?? "UNKNOWN", message: err.message, hint: err.hint, requestId: err.requestId };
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

  if (origins.length) {
    server.registerTool(
      "wallet_fetch",
      {
        description: `GET a URL and pay if the site asks, using x402. Allowed sites: ${origins.join(", ")}`,
        inputSchema: z.object({
          url: z.string(),
          maxPrice: amount.describe("Most to pay, in the smallest unit of the wallet's token (7 decimals)."),
          requestId: z
            .string()
            .describe("Your own id for this purchase. Reuse it when retrying, so it is never paid twice."),
        }),
      },
      async ({ url, maxPrice, requestId }) => {
        try {
          if (!URL.canParse(url) || !origins.includes(new URL(url).origin)) {
            throw new Error(`this wallet may only fetch from ${origins.join(", ")}`);
          }
          const w = await wallet();
          const res = await w.fetch(url, {
            maxPrice: BigInt(maxPrice),
            requestId,
            // A redirect could lead away from the allowed sites.
            init: { redirect: "error" },
          });
          const text = await res.text();
          const body = { status: res.status, body: text.slice(0, MAX_BODY), truncated: text.length > MAX_BODY };
          return { content: [{ type: "text", text: json(body) }], isError: !res.ok };
        } catch (err: any) {
          return failure(err);
        }
      },
    );
  }

  return server;
}

serveStdio(() => createServer());
console.error("kleidi mcp server listening on stdio");
