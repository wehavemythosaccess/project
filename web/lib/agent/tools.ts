import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Customer } from "@/lib/account";
import { AgentError, getAgentOrder, listAgentOrders, placeAgentOrder } from "./orders";
import { getQuote, startQuote, type Quote } from "./quote";

// The tools of the Sourcery MCP server (/api/mcp). Every call acts as the customer that
// owns the API key; see app/api/mcp/route.ts for how the key is checked.

/** What the route puts into AuthInfo.extra for each authenticated request. */
export interface AgentAuth extends Customer {
  keyId: string;
  /** Public origin of the request, for the checkout's return URL. */
  origin: string;
}

const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] });
const fail = (message: string) => ({ content: [{ type: "text" as const, text: message }], isError: true });

function authOf(ctx: { http?: { authInfo?: { extra?: Record<string, unknown> } } }): AgentAuth {
  const auth = ctx.http?.authInfo?.extra as AgentAuth | undefined;
  if (!auth?.id) throw new AgentError("Not authenticated.");
  return auth;
}

/** Runs a tool body, turning expected failures into tool errors the agent can read. */
async function run<T>(body: () => Promise<T>) {
  try {
    return json(await body());
  } catch (error) {
    if (error instanceof AgentError) return fail(error.message);
    console.error("MCP tool failed:", error);
    return fail("The server could not complete this call. Try again later.");
  }
}

/** A quote without the offers the agent does not need for picking a plan. */
function summarize(quote: Quote) {
  return {
    ...quote,
    pendingLines: quote.lines.filter((l) => l.source === "pending").length,
    liveLines: quote.lines.filter((l) => l.source === "live").length,
    lines: quote.lines.map(({ offers, ...line }) => ({
      ...line,
      offers: offers
        ? Object.fromEntries(
            Object.entries(offers).map(([mode, o]) => [
              mode,
              {
                supplier: o.supplier,
                origin: o.origin,
                unitPriceEur: Math.round(o.unitPrice * 10000) / 10000,
                leadDays: o.leadDays,
                ...(o.url ? { url: o.url } : {}),
              },
            ]),
          )
        : undefined,
    })),
  };
}

const MODE = z
  .enum(["cheapest", "best", "fastest"])
  .describe("cheapest: lowest price. best: the supplier the sourcing verdict names. fastest: earliest delivery.");

export function registerTools(server: McpServer) {
  server.registerTool(
    "source_bom",
    {
      title: "Source a BOM",
      description:
        "Starts sourcing a bill of materials and returns a quoteId at once. Live sourcing takes a few minutes: " +
        "call get_quote with the quoteId until its status is \"ready\", then place_order. " +
        "Lines are merged by part and package; quantities are total pieces.",
      inputSchema: z.object({
        board: z.string().min(1).max(120).describe("Name of the board or project, shown on the order."),
        lines: z
          .array(
            z.object({
              part: z.string().min(1).max(80).describe('Manufacturer part number, or a value like "10k" or "100nF" for passives.'),
              quantity: z.number().int().min(1).max(1_000_000).describe("Total pieces needed."),
              package: z.string().max(80).optional().describe('Package or footprint, e.g. "0603" or "QFN-48".'),
              category: z
                .enum(["Capacitor", "Resistor", "Inductor", "Diode", "IC", "Connector", "Transistor", "Crystal", "Other"])
                .optional(),
              refs: z.array(z.string().max(20)).max(500).optional().describe('Reference designators, e.g. ["C1","C4"].'),
            }),
          )
          .min(1)
          .max(500),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ board, lines }, ctx) =>
      run(async () => {
        const auth = authOf(ctx);
        const quoteId = await startQuote(auth.id, board, lines);
        const quote = await getQuote(auth.id, quoteId);
        return summarize(quote!);
      }),
  );

  server.registerTool(
    "get_quote",
    {
      title: "Read a quote",
      description:
        "Offers per BOM line for each plan (cheapest, best, fastest) and the EUR total per plan. " +
        "While status is \"sourcing\", some lines are still pending; call again in about a minute. " +
        "After about 10 minutes pending lines fall back to simulated offers.",
      inputSchema: z.object({ quoteId: z.string().uuid() }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ quoteId }, ctx) =>
      run(async () => {
        const quote = await getQuote(authOf(ctx).id, quoteId);
        if (!quote) throw new AgentError(`No quote ${quoteId} for this account.`);
        return summarize(quote);
      }),
  );

  server.registerTool(
    "place_order",
    {
      title: "Place an order",
      description:
        "Orders every line of a ready quote with the chosen plan. The total is computed on the server. " +
        "Returns a Creem checkoutUrl: the customer must open it and pay; only then are the parts ordered. " +
        "Confirm the plan and total with the customer before calling this.",
      inputSchema: z.object({
        quoteId: z.string().uuid(),
        mode: MODE,
        promoCode: z.string().max(40).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ quoteId, mode, promoCode }, ctx) =>
      run(async () => {
        const auth = authOf(ctx);
        return placeAgentOrder(auth, quoteId, mode, promoCode, auth.origin);
      }),
  );

  server.registerTool(
    "list_orders",
    {
      title: "List orders",
      description: "The account's orders, newest first, with total, plan and whether they are paid.",
      inputSchema: z.object({ limit: z.number().int().min(1).max(100).default(20) }),
      annotations: { readOnlyHint: true },
    },
    async ({ limit }, ctx) =>
      run(async () => {
        const orders = await listAgentOrders(authOf(ctx).id, limit);
        return orders.map(({ lines, ...o }) => ({ ...o, totalEur: o.totalCents / 100, lineCount: lines.length }));
      }),
  );

  server.registerTool(
    "get_order",
    {
      title: "Read an order",
      description: "One order with its lines (part, quantity, supplier, unit price in EUR, lead days) and payment state.",
      inputSchema: z.object({ orderId: z.string().regex(/^[\w-]{1,60}$/) }),
      annotations: { readOnlyHint: true },
    },
    async ({ orderId }, ctx) =>
      run(async () => {
        const order = await getAgentOrder(authOf(ctx).id, orderId);
        if (!order) throw new AgentError(`No order ${orderId} for this account.`);
        return { ...order, totalEur: order.totalCents / 100 };
      }),
  );
}
