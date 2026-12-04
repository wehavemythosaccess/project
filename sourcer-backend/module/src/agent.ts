// Ordering MCP server, served by this module at POST /v1/database/sourcer/route/mcp.
//
// Agents connect with `Authorization: Bearer <API key>` and talk MCP (JSON-RPC 2.0 over Streamable
// HTTP, stateless, plain JSON responses). Tools:
//   source_bom   queue a sourcing run for a BOM, return a quote id
//   get_quote    offers per line and the EUR total per plan (cheapest, best, fastest)
//   place_order  price the quote here, create the Creem checkout through the web app, record the order
//   list_orders, get_order
//   get_credits  the account's credit balance and what sourcing costs
//
// Sourcing costs credits (credits.ts): queueRun charges LINE_COST per line in the transaction of
// source_bom, and the line cache gives part of it back. The agent sees the charge on the quote.
//
// The web app (Clerk-authenticated customers) manages keys and lists a customer's agent orders through
// the /agent/* routes, authenticated with the shared secret SOURCER_MCP_SECRET in `x-sourcery-secret`.
// Payment itself stays in the web app: place_order calls its POST /api/checkout (MCP_WEB_URL), which
// owns the Creem and Mouser credentials, with the order id. Orders are recorded in purchase_order /
// purchase_order_line like every other order (status `placed`); the web app's Creem webhook moves
// them to paid, ordering and ordered with set_order_status. Tables: agent_tables.ts, order_tables.ts.
import { SyncResponse } from 'spacetimedb/server';
import { sha256Hex } from './sha256';
import { CATEGORY, MODES, isGeneric, parseEcbRates, plansFor, isFinal, TERMINAL_RUN, type Mode, type PlanOffer } from './pricing';
import { json, queryParam, fromWeb, forbidden, ms, isoOf as iso, ecbRates } from './http_util';
import { destinationOf } from './access';
import { createOrder, newOrderId, orderError, orderJson, recordCheckout } from './orders';
import { creditsOf, rescaleCredits, LINE_COST, CACHED_LINE_COST, type Credits } from './credits';

type Any = any;

export interface AgentDeps {
  queueRun: (
    ctx: Any, runId: string, bomName: string,
    lines: Array<{ lineId: number; mpn: string; qtyPerBoard: number; description?: string; kind?: string }>,
    buildQty: number, destination: string, source: string, csvRows: number, ownerId: string
  ) => void;
  /** The run document (sourcer-backend/schema) as it stands, or null for an unknown run. */
  loadDoc: (db: Any, runId: string) => Any;
}

const SERVER_INFO = { name: 'sourcery', version: '1.0.0' };
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const INSTRUCTIONS =
  'Sourcery sources a PCB bill of materials across distributors and orders it. Flow: source_bom -> ' +
  'get_quote (repeat about once a minute until status is "ready") -> confirm plan and total with the user -> ' +
  'place_order -> give the user the checkoutUrl to pay. Prices are in EUR. Sourcing costs credits (one credit ' +
  `is one cent): ${LINE_COST} per merged BOM line, taken when source_bom starts; a line answered from the cache ` +
  `costs ${CACHED_LINE_COST} and the rest comes back. get_credits shows the balance; the customer buys credits in ` +
  'the Sourcery workspace (Credits page).';
const MAX_LINES = 40; // a live line costs about a dozen paid Keenable queries
const MAX_QUOTES_PER_HOUR = 6;
const MAX_KEYS_PER_USER = 20;
const QUOTE_TIMEOUT_MS = 20 * 60_000; // pending lines count as unavailable after this
const round2 = (n: number) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------- small helpers
class ToolError extends Error {}

function str(v: unknown, name: string, max: number, optional = false): string | undefined {
  if (v === undefined || v === null || v === '') {
    if (optional) return undefined;
    throw new ToolError(`${name} is required`);
  }
  if (typeof v !== 'string' || v.trim().length === 0 || v.length > max) throw new ToolError(`${name} must be a string of 1..${max} characters`);
  return v.trim();
}
function int(v: unknown, name: string, min: number, max: number, fallback?: number): number {
  if (v === undefined && fallback !== undefined) return fallback;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new ToolError(`${name} must be an integer in ${min}..${max}`);
  return v;
}

/** The web app's base URL (MCP_WEB_URL), or '' when it is not set. */
function webBase(ctx: Any): string {
  const url = String(ctx.env.MCP_WEB_URL ?? '').replace(/\/$/, '');
  return /^https?:\/\//.test(url) ? url : '';
}

// ---------------------------------------------------------------- credits
/** What a run has cost so far: its charge less the cache refunds and a cancel refund. Call inside withTx. */
function runCharge(tx: Any, runId: string): number {
  const charge = tx.db.creditEvent.id.find(`run:${runId}`);
  if (!charge) return 0;
  let net = -charge.delta;
  for (const c of tx.db.cachedLine.runId.filter(runId)) net -= tx.db.creditEvent.id.find(`cache:${runId}:${c.lineId}`)?.delta ?? 0;
  net -= tx.db.creditEvent.id.find(`refund:${runId}`)?.delta ?? 0;
  return Math.max(0, net);
}

function showCredits(ctx: Any, c: Credits) {
  const web = webBase(ctx);
  return {
    balance: c.balance, purchased: c.purchased, spent: c.spent,
    lineCost: LINE_COST, cachedLineCost: CACHED_LINE_COST,
    linesAffordable: Math.floor(c.balance / LINE_COST),
    ...(web ? { buyUrl: `${web}/dashboard/credits` } : {}),
  };
}

// ---------------------------------------------------------------- BOM lines

/** One merged BOM line of a quote. `lineId` is the line id in the sourcing run. */
interface AgentLine {
  lineId: number;
  part: string;
  package: string;
  category: string;
  quantity: number;
  /** The part term sent to the run: the value for real part numbers, "<value> <package>" for passives. */
  term: string;
}

/** Category from the value when the agent gives none and refs do not tell: "100nF" is a capacitor. */
function guessCategory(part: string): string {
  if (/^\d+(\.\d+)?\s*[pnuµm]?F$/i.test(part)) return 'Capacitor';
  if (/^\d+(\.\d+)?\s*[pnuµm]?H$/i.test(part)) return 'Inductor';
  if (/^\d+(\.\d+)?\s*[kKmMR]?\d*\s*(Ω|ohms?)?$/i.test(part)) return 'Resistor';
  return 'Other';
}

function parseLines(raw: unknown): AgentLine[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_LINES) throw new ToolError(`lines must hold 1..${MAX_LINES} BOM lines`);
  // Pass 1: one entry per part and package; the first known category wins.
  const byPart = new Map<string, Omit<AgentLine, 'lineId' | 'term'>>();
  raw.forEach((item: Any, i: number) => {
    const at = `lines[${i}]`;
    const part = str(item?.part, `${at}.part`, 80)!;
    const quantity = int(item?.quantity, `${at}.quantity`, 1, 1_000_000);
    const pkg = str(item?.package, `${at}.package`, 80, true) ?? '';
    const refs: string[] = Array.isArray(item?.refs) ? item.refs.filter((r: unknown) => typeof r === 'string').slice(0, 500) : [];
    const prefix = refs[0]?.match(/^[A-Za-z]+/)?.[0].toUpperCase() ?? '';
    const category = str(item?.category, `${at}.category`, 40, true) ?? CATEGORY[prefix] ?? CATEGORY[prefix[0]] ?? guessCategory(part);
    const key = `${part}|${pkg}`.toLowerCase();
    const same = byPart.get(key);
    if (!same) byPart.set(key, { part, package: pkg, category, quantity });
    else {
      same.quantity += quantity;
      if (same.category === 'Other') same.category = category;
    }
  });
  // Pass 2: the backend merges equal part terms, so lines must have unique terms.
  const byTerm = new Map<string, AgentLine>();
  for (const l of byPart.values()) {
    const term = isGeneric(l.category) && l.package ? `${l.part} ${l.package}` : l.part;
    const same = byTerm.get(term.toLowerCase());
    if (same) same.quantity += l.quantity;
    else byTerm.set(term.toLowerCase(), { ...l, lineId: byTerm.size + 1, term });
  }
  return [...byTerm.values()];
}

// ---------------------------------------------------------------- offers and plans
// The rules are the shared ones in pricing.ts, the same the web app shows and orders with.
type Offer = PlanOffer;

// ---------------------------------------------------------------- quotes
interface QuoteLine {
  part: string;
  package: string;
  quantity: number;
  /** priced: offers below. pending: the run is still on it. unavailable: nobody sells it in stock. */
  status: 'priced' | 'pending' | 'unavailable';
  offers?: Record<Mode, Offer>;
}
interface Quote {
  quoteId: string;
  runId: string;
  board: string;
  status: 'sourcing' | 'ready';
  runStatus: string;
  createdAt: string | null;
  lines: QuoteLine[];
  totalsEur: Record<Mode, number>;
  /** Credits this quote's run has cost so far (falls while cached lines are refunded). */
  creditsCharged: number;
}

function readQuote(ctx: Any, deps: AgentDeps, userId: string, quoteId: string): Quote {
  const found = ctx.withTx((tx: Any) => {
    const q = tx.db.agentQuote.quoteId.find(quoteId);
    if (!q || q.userId !== userId) return null;
    return { q, doc: deps.loadDoc(tx.db, q.runId), charged: runCharge(tx, q.runId) };
  });
  if (!found) throw new ToolError(`No quote ${quoteId} for this account.`);
  const { q, doc, charged } = found;
  const now = ms(ctx.timestamp);
  const lines: AgentLine[] = JSON.parse(q.linesJson);
  const runStatus: string = doc?.run?.status ?? 'unknown';
  const finished = TERMINAL_RUN.includes(runStatus) || now > ms(q.createdAt) + QUOTE_TIMEOUT_MS;
  const needsRates = (doc?.lines ?? []).some((l: Any) => (l.offers ?? []).some((o: Any) => o.currency && o.currency !== 'EUR'));
  const rates = needsRates ? ecbRates(ctx, now, parseEcbRates) : {};

  const quoted: QuoteLine[] = lines.map((line) => {
    const base = { part: line.part, package: line.package, quantity: line.quantity };
    const docLine = doc?.lines?.find((l: Any) => l.line_id === line.lineId);
    // A verdict other than OK is not final: broker offers and alternatives arrive after it.
    if (docLine && (finished || isFinal(docLine, runStatus))) {
      const offers = plansFor(docLine, now, rates);
      if (offers) return { ...base, status: 'priced', offers };
    }
    return { ...base, status: finished ? 'unavailable' : 'pending' };
  });
  const totalsEur = Object.fromEntries(
    // what is paid: each line's bought quantity (MOQ, order multiple, price break) at its unit price
    MODES.map((m) => [m, round2(quoted.reduce((s, l) => s + (l.offers ? l.offers[m].total : 0), 0))])
  ) as Record<Mode, number>;
  return {
    quoteId: q.quoteId,
    runId: q.runId,
    board: q.board,
    status: quoted.some((l) => l.status === 'pending') ? 'sourcing' : 'ready',
    runStatus,
    createdAt: iso(q.createdAt),
    lines: quoted,
    totalsEur,
    creditsCharged: charged,
  };
}

/** The quote as the agent sees it: rounded prices, no internal order codes. */
function showQuote({ runId: _runId, ...q }: Quote) {
  return {
    ...q,
    pendingLines: q.lines.filter((l) => l.status === 'pending').length,
    unavailableLines: q.lines.filter((l) => l.status === 'unavailable').length,
    lines: q.lines.map((l) => ({
      ...l,
      offers: l.offers
        ? Object.fromEntries(
            MODES.map((m) => {
              const o = l.offers![m];
              return [m, {
                supplier: o.supplier, origin: o.origin, broker: o.broker,
                unitPriceEur: Math.round(o.unitPrice * 10_000) / 10_000, buyQuantity: o.buyQty, totalEur: round2(o.total),
                leadDays: o.leadDays,
                ...(o.url ? { url: o.url } : {}),
              }];
            })
          )
        : undefined,
    })),
  };
}

// ---------------------------------------------------------------- tools
interface Caller { userId: string; email: string; name: string }

const TOOLS = [
  {
    name: 'source_bom',
    title: 'Source a BOM',
    description:
      `Starts sourcing a bill of materials (up to ${MAX_LINES} lines) and returns a quoteId at once. Live sourcing ` +
      'takes a few minutes: call get_quote about once a minute until status is "ready", then place_order. ' +
      'Lines with the same part (and package, for passives) are merged; quantities are total pieces. ' +
      `Costs ${LINE_COST} credits per merged line, taken at once (lines answered from the cache cost ` +
      `${CACHED_LINE_COST}; the rest comes back). Without enough credits nothing starts: check get_credits first ` +
      'for a large BOM.',
    inputSchema: {
      type: 'object',
      properties: {
        board: { type: 'string', maxLength: 120, description: 'Name of the board or project, shown on the order.' },
        lines: {
          type: 'array', minItems: 1, maxItems: MAX_LINES,
          items: {
            type: 'object',
            properties: {
              part: { type: 'string', maxLength: 80, description: 'Manufacturer part number, or a value like "10k" or "100nF" for passives.' },
              quantity: { type: 'integer', minimum: 1, maximum: 1_000_000, description: 'Total pieces needed.' },
              package: { type: 'string', maxLength: 80, description: 'Package or footprint, e.g. "0603". Needed for passives.' },
              category: { type: 'string', enum: ['Capacitor', 'Resistor', 'Inductor', 'Diode', 'IC', 'Connector', 'Transistor', 'Crystal', 'Other'] },
              refs: { type: 'array', items: { type: 'string' }, description: 'Reference designators, e.g. ["C1","C4"].' },
            },
            required: ['part', 'quantity'],
          },
        },
      },
      required: ['board', 'lines'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'get_quote',
    title: 'Read a quote',
    description:
      'Offers per BOM line for each plan (cheapest, best, fastest) and the EUR total per plan. While status is ' +
      '"sourcing", some lines are pending; call again in about a minute. Lines nobody sells in stock are "unavailable" ' +
      'and are left out of the totals and the order. Each offer buys buyQuantity pieces (at least the quantity, raised ' +
      'to the seller\'s minimum order, order multiple or a cheaper price break) for totalEur; totals add those up. ' +
      'creditsCharged is what sourcing this quote has cost in credits so far.',
    inputSchema: { type: 'object', properties: { quoteId: { type: 'string' } }, required: ['quoteId'] },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'place_order',
    title: 'Place an order',
    description:
      'Orders every priced line of a ready quote with one plan. The total is computed on the server. Returns a ' +
      'checkoutUrl: the customer opens it and pays; only then are the parts ordered. The agent cannot pay. ' +
      'Confirm the plan and total with the customer before calling this.',
    inputSchema: {
      type: 'object',
      properties: {
        quoteId: { type: 'string' },
        mode: { type: 'string', enum: MODES, description: 'cheapest: lowest price. best: the supplier the sourcing verdict names. fastest: earliest delivery.' },
        promoCode: { type: 'string', maxLength: 40 },
      },
      required: ['quoteId', 'mode'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'list_orders',
    title: 'List orders',
    description: 'Orders placed with this account\'s API keys, newest first, with total, plan and payment state.',
    inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 100 } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_order',
    title: 'Read an order',
    description: 'One order with its status (placed, paid, ordering, ordered, failed, cancelled), lines (part, quantity, supplier, unit price in EUR, lead days, line status) and checkout link.',
    inputSchema: { type: 'object', properties: { orderId: { type: 'string' } }, required: ['orderId'] },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_credits',
    title: 'Read credits',
    description:
      `The account's credits (one credit is one cent): balance, purchased, spent, what a BOM line costs ` +
      `(lineCost ${LINE_COST}, cachedLineCost ${CACHED_LINE_COST}), how many lines the balance pays for, and ` +
      'buyUrl, where the customer buys more. Agents cannot buy credits.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
];

const PAID = new Set(['paid', 'ordering', 'ordered']);

/** An agent order joined with its purchase_order row and lines. Call inside withTx. */
function orderView(tx: Any, a: Any, withLines: boolean) {
  const o = tx.db.purchaseOrder.id.find(a.orderId);
  const lines = [...tx.db.purchaseOrderLine.orderId.filter(a.orderId)].sort((x: Any, y: Any) => x.lineIndex - y.lineIndex);
  const status: string = o?.status ?? 'unknown';
  return {
    orderId: a.orderId, quoteId: a.quoteId, board: o?.board ?? '', mode: o?.mode ?? '',
    status, paid: PAID.has(status), totalEur: o ? Number(o.totalCents) / 100 : 0,
    checkoutUrl: a.checkoutUrl ?? null, detail: o?.detail ?? '',
    placedAt: iso(a.placedAt), updatedAt: o ? iso(o.updatedAt) : null,
    ...(withLines
      ? {
          lines: lines.map((l: Any) => ({
            part: l.part, mpn: l.mpn, qty: l.qty, needQty: l.needQty || l.qty, supplier: l.supplier, unitPriceEur: l.unitPriceEur,
            leadDays: l.leadDays, status: l.status, ...(l.supplierOrderId ? { supplierOrderId: l.supplierOrderId } : {}),
          })),
        }
      : { lineCount: lines.length }),
  };
}

function sourceBom(ctx: Any, deps: AgentDeps, caller: Caller, args: Any) {
  const board = str(args.board, 'board', 120)!;
  const lines = parseLines(args.lines);
  const now = ms(ctx.timestamp);
  const quoteId = ctx.newUuidV4().toString();
  const runId = `mcp-${quoteId}`;
  const balance = ctx.withTx((tx: Any) => {
    const recent = [...tx.db.agentQuote.userId.filter(caller.userId)].filter((q: Any) => now - ms(q.createdAt) < 3_600_000);
    if (recent.length >= MAX_QUOTES_PER_HOUR) throw new ToolError(`At most ${MAX_QUOTES_PER_HOUR} BOMs per hour. Reuse a quote with get_quote.`);
    try {
      deps.queueRun(
        tx, runId, board,
        lines.map((l) => ({ lineId: l.lineId, mpn: l.term, qtyPerBoard: l.quantity, description: l.category, kind: isGeneric(l.category) ? 'generic' : 'mpn' })),
        1, destinationOf(tx, caller.userId), 'mcp', 0, caller.userId
      );
    } catch (e) {
      // Not enough credits (credits.ts): say where to get them.
      const msg = (e as Error)?.message ?? '';
      if (!msg.startsWith('No credits left')) throw e;
      const web = webBase(ctx);
      throw new ToolError(`${msg}${web ? ` Buy link for the customer: ${web}/dashboard/credits.` : ''}`);
    }
    tx.db.agentQuote.insert({ quoteId, userId: caller.userId, board, runId, linesJson: JSON.stringify(lines), createdAt: tx.timestamp });
    return creditsOf(tx, caller.userId).balance;
  });
  const quote = showQuote(readQuote(ctx, deps, caller.userId, quoteId));
  return { ...quote, credits: { charged: quote.creditsCharged, balance } };
}

// The order is priced here with the shared rules (orders.ts) and stored first; the web app then
// creates the Creem checkout for that stored order (POST /api/checkout with the shared secret), so
// no price ever comes from the agent. The web app answers with the checkout, which is stored here:
// the web app does not call back into the module while this handler waits for it.
function placeOrder(ctx: Any, deps: AgentDeps, caller: Caller, args: Any) {
  const quoteId = str(args.quoteId, 'quoteId', 80)!;
  const mode = args.mode as Mode;
  if (!MODES.includes(mode)) throw new ToolError(`mode must be one of ${MODES.join(', ')}`);
  const promoCode = str(args.promoCode, 'promoCode', 40, true);
  const webUrl = webBase(ctx);
  if (!webUrl) throw new ToolError('Ordering is not configured on this server yet (MCP_WEB_URL).');

  const quote = readQuote(ctx, deps, caller.userId, quoteId);
  if (quote.status !== 'ready') throw new ToolError('The quote is still sourcing. Call get_quote again in a minute.');
  const now = ms(ctx.timestamp);
  const orderId = newOrderId(ctx);
  const rates = ecbRates(ctx, now, parseEcbRates); // fetched outside the transaction
  const created = ctx.withTx((tx: Any) => {
    const doc = deps.loadDoc(tx.db, quote.runId);
    try {
      const made = createOrder(tx, orderId, doc, {
        userId: caller.userId, runId: quote.runId, board: quote.board, mode, picks: {},
        destination: destinationOf(tx, caller.userId), source: 'mcp',
      }, now, rates);
      tx.db.agentOrder.insert({ orderId, userId: caller.userId, quoteId, checkoutUrl: undefined, placedAt: tx.timestamp });
      return { ...made, order: orderJson(tx, tx.db.purchaseOrder.id.find(orderId), false) };
    } catch (e) {
      throw new ToolError(orderError(e));
    }
  });

  let res: Any;
  try {
    res = ctx.http.fetch(`${webUrl}/api/checkout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-sourcery-secret': String(ctx.env.SOURCER_MCP_SECRET ?? '') },
      body: JSON.stringify({ order: created.order, userId: caller.userId, promoCode }),
    });
  } catch {
    throw new ToolError(`Order ${orderId} is recorded, but the payment service could not be reached. Try again later.`);
  }
  let reply: Any = {};
  try { reply = res.json(); } catch { /* not JSON */ }
  if (res.status === 503) {
    return {
      orderId, checkoutUrl: null, totalEur: Number(created.order.total_cents) / 100, leftOut: created.unpriced,
      note: 'Payments are not configured on the web app yet: the order is recorded and waits unpaid. Nothing is ordered until it is paid.',
    };
  }
  if (res.status !== 200 || typeof reply.url !== 'string') throw new ToolError(`Checkout failed: ${reply.error ?? `HTTP ${res.status}`}`);
  ctx.withTx((tx: Any) => {
    recordCheckout(tx, orderId, reply.record);
    const a = tx.db.agentOrder.orderId.find(orderId);
    if (a) tx.db.agentOrder.orderId.update({ ...a, checkoutUrl: reply.url });
  });
  return {
    orderId,
    checkoutUrl: reply.url,
    totalEur: Number(reply.record?.chargedCents ?? 0) / 100,
    discountPct: Number(reply.record?.discountPct) || 0,
    supplierCart: Boolean(reply.record?.cartKey),
    leftOut: created.unpriced,
    note: 'Give checkoutUrl to the customer: the parts are ordered once they pay there.',
  };
}

function callTool(ctx: Any, deps: AgentDeps, caller: Caller, name: string, args: Any) {
  switch (name) {
    case 'source_bom':
      return sourceBom(ctx, deps, caller, args);
    case 'get_quote':
      return showQuote(readQuote(ctx, deps, caller.userId, str(args.quoteId, 'quoteId', 80)!));
    case 'place_order':
      return placeOrder(ctx, deps, caller, args);
    case 'list_orders': {
      const limit = int(args.limit, 'limit', 1, 100, 20);
      return ctx.withTx((tx: Any) =>
        [...tx.db.agentOrder.userId.filter(caller.userId)]
          .sort((a: Any, b: Any) => ms(b.placedAt) - ms(a.placedAt))
          .slice(0, limit)
          .map((a: Any) => orderView(tx, a, false))
      );
    }
    case 'get_credits':
      return showCredits(ctx, ctx.withTx((tx: Any) => {
        rescaleCredits(tx); // once: balances from before a credit was one cent
        return creditsOf(tx, caller.userId);
      }));
    case 'get_order': {
      const orderId = str(args.orderId, 'orderId', 80)!;
      const view = ctx.withTx((tx: Any) => {
        const a = tx.db.agentOrder.orderId.find(orderId);
        return a && a.userId === caller.userId ? orderView(tx, a, true) : null;
      });
      if (!view) throw new ToolError(`No order ${orderId} for this account.`);
      return view;
    }
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------- JSON-RPC
function authenticate(ctx: Any, req: Any): Caller | null {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') ?? '');
  if (!m || m[1].length > 200) return null;
  const hash = sha256Hex(m[1]);
  return ctx.withTx((tx: Any) => {
    const k = tx.db.apiKey.hash.find(hash);
    if (!k || k.revokedAt) return null;
    tx.db.apiKey.keyId.update({ ...k, lastUsedAt: tx.timestamp });
    return { userId: k.userId, email: k.userEmail, name: k.userName };
  });
}

function rpc(ctx: Any, deps: AgentDeps, caller: Caller, msg: Any): Any {
  const params = msg.params ?? {};
  switch (msg.method) {
    case 'initialize': {
      const asked = params.protocolVersion;
      return {
        result: {
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        },
      };
    }
    case 'ping':
      return { result: {} };
    case 'tools/list':
      return { result: { tools: TOOLS } };
    case 'tools/call': {
      try {
        const out = callTool(ctx, deps, caller, String(params.name), params.arguments ?? {});
        if (out === undefined) return { error: { code: -32602, message: `Unknown tool ${params.name}` } };
        return { result: { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], structuredContent: Array.isArray(out) ? { items: out } : out } };
      } catch (e) {
        // Reducer-style errors (SenderError from queueRun) are safe to show; anything else is not.
        const known = e instanceof ToolError || (e as Any)?.name === 'SenderError';
        if (!known) console.error(`mcp tool ${params.name} failed: ${e}`);
        const text = known ? (e as Error).message : 'The server could not complete this call. Try again later.';
        return { result: { content: [{ type: 'text', text }], isError: true } };
      }
    }
    default:
      return { error: { code: -32601, message: `Method not found: ${msg.method}` } };
  }
}

// ---------------------------------------------------------------- OAuth discovery (RFC 9728)
// Agents that speak MCP OAuth (Codex, Claude Code) get a 401 that points at this server's protected
// resource metadata, which names the web app (MCP_WEB_URL) as the authorization server. The web app
// signs the user in with Clerk and hands the agent an API key as its access token (web/lib/oauth.ts).

/** Public URL of this module's routes, e.g. https://sourcer.example/v1/database/sourcer/route. */
function routeBase(req: Any): string {
  const raw: string = req.url || req.uri || '';
  const abs = /^(https?):\/\/([^/]+)(\/[^?]*)?/.exec(raw);
  const proto = req.headers.get('x-forwarded-proto') ?? abs?.[1] ?? 'http';
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? abs?.[2] ?? 'localhost';
  const path = (abs ? abs[3] ?? '/' : raw.split('?')[0]).replace(/\/(mcp|oauth-protected-resource)\/?$/, '');
  return `${proto}://${host}${path}`;
}

function webOrigin(ctx: Any): string | null {
  const url = String(ctx.env.MCP_WEB_URL ?? '').replace(/\/$/, '');
  return /^https?:\/\//.test(url) ? url : null;
}

// ---------------------------------------------------------------- HTTP handlers
export function makeAgentHandlers(deps: AgentDeps) {
  /** GET /oauth-protected-resource: where agents sign in for this server. */
  const protectedResource = (ctx: Any, req: Any) => {
    const web = webOrigin(ctx);
    if (!web) return json({ error: 'OAuth is not configured (MCP_WEB_URL)' }, 404);
    return json(
      {
        resource: `${routeBase(req)}/mcp`,
        authorization_servers: [web],
        bearer_methods_supported: ['header'],
        scopes_supported: ['orders'],
        resource_name: 'Sourcery',
        resource_documentation: `${web}/dashboard/agents`,
      },
      200,
      { 'cache-control': 'public, max-age=300' }
    );
  };

  /** POST /mcp: one JSON-RPC message per request (no batches), answered with plain JSON. GET: 401 without a key, else 405 (no SSE stream). */
  const mcp = (ctx: Any, req: Any) => {
    // Auth first: OAuth clients probe with a GET and read the WWW-Authenticate hint from the 401.
    const caller = authenticate(ctx, req);
    if (!caller) {
      const hint = webOrigin(ctx) ? `, resource_metadata="${routeBase(req)}/oauth-protected-resource", scope="orders"` : '';
      return json({ error: 'invalid_token', error_description: 'Sign in through your agent (OAuth) or send Authorization: Bearer <API key> from the Sourcery dashboard.' }, 401, {
        'www-authenticate': `Bearer realm="sourcery", error="invalid_token"${hint}`,
      });
    }
    if (req.method !== 'POST') return json({ error: 'Use POST' }, 405, { allow: 'POST' });
    let msg: Any;
    try {
      msg = req.json();
    } catch {
      return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400);
    }
    if (Array.isArray(msg) || typeof msg !== 'object' || msg === null || msg.jsonrpc !== '2.0') {
      return json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Send one JSON-RPC 2.0 message per request' } }, 400);
    }
    if (msg.id === undefined || msg.id === null) return new SyncResponse(null, { status: 202 }); // notification or response
    return json({ jsonrpc: '2.0', id: msg.id, ...rpc(ctx, deps, caller, msg) });
  };


  /** POST /agent/keys {keyId, hash, prefix, name, userId, userEmail, userName}: register a key the web app made. */
  const createKey = (ctx: Any, req: Any) => {
    if (!fromWeb(ctx, req)) return forbidden();
    let b: Any;
    try { b = req.json(); } catch { return json({ error: 'bad JSON' }, 400); }
    if (!/^[0-9a-f]{64}$/.test(b?.hash ?? '') || !/^[\w-]{8,64}$/.test(b?.keyId ?? '') || typeof b?.userId !== 'string' || !b.userId) {
      return json({ error: 'keyId, hash (hex SHA-256) and userId are required' }, 400);
    }
    const result = ctx.withTx((tx: Any) => {
      const active = [...tx.db.apiKey.userId.filter(b.userId)].filter((k: Any) => !k.revokedAt);
      if (active.length >= MAX_KEYS_PER_USER) return `At most ${MAX_KEYS_PER_USER} keys. Revoke one first.`;
      if (tx.db.apiKey.hash.find(b.hash) || tx.db.apiKey.keyId.find(b.keyId)) return 'Key already exists.';
      tx.db.apiKey.insert({
        keyId: b.keyId, hash: b.hash, userId: b.userId, userEmail: String(b.userEmail ?? '').slice(0, 200),
        userName: String(b.userName ?? '').slice(0, 200), name: String(b.name ?? 'Agent').slice(0, 60),
        prefix: String(b.prefix ?? '').slice(0, 20), createdAt: tx.timestamp, lastUsedAt: undefined, revokedAt: undefined,
      });
      return null;
    });
    return result ? json({ error: result }, 400) : json({ ok: true });
  };

  /** GET /agent/keys?user=<id>: the user's active keys. */
  const listKeys = (ctx: Any, req: Any) => {
    if (!fromWeb(ctx, req)) return forbidden();
    const user = queryParam(req, 'user');
    if (!user) return json({ error: 'user parameter missing' }, 400);
    const keys = ctx.withTx((tx: Any) =>
      [...tx.db.apiKey.userId.filter(user)]
        .filter((k: Any) => !k.revokedAt)
        .sort((a: Any, b: Any) => ms(b.createdAt) - ms(a.createdAt))
        .map((k: Any) => ({ id: k.keyId, name: k.name, prefix: k.prefix, createdAt: iso(k.createdAt), lastUsedAt: iso(k.lastUsedAt) }))
    );
    return json({ keys });
  };

  /** POST /agent/keys/revoke {keyId, userId} */
  const revokeKey = (ctx: Any, req: Any) => {
    if (!fromWeb(ctx, req)) return forbidden();
    let b: Any;
    try { b = req.json(); } catch { return json({ error: 'bad JSON' }, 400); }
    const revoked = ctx.withTx((tx: Any) => {
      const k = tx.db.apiKey.keyId.find(String(b?.keyId ?? ''));
      if (!k || k.userId !== b?.userId || k.revokedAt) return false;
      tx.db.apiKey.keyId.update({ ...k, revokedAt: tx.timestamp });
      return true;
    });
    return json({ revoked }, revoked ? 200 : 404);
  };

  /** GET /agent/orders?user=<id>: the user's agent orders, newest first. */
  const listOrders = (ctx: Any, req: Any) => {
    if (!fromWeb(ctx, req)) return forbidden();
    const user = queryParam(req, 'user');
    if (!user) return json({ error: 'user parameter missing' }, 400);
    const orders = ctx.withTx((tx: Any) =>
      [...tx.db.agentOrder.userId.filter(user)]
        .sort((a: Any, b: Any) => ms(b.placedAt) - ms(a.placedAt))
        .slice(0, 100)
        .map((a: Any) => orderView(tx, a, false))
    );
    return json({ orders });
  };

  return { mcp, protectedResource, createKey, listKeys, revokeKey, listOrders };
}
