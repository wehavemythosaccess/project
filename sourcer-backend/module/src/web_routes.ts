// Routes the web server calls for its signed-in customers and admins, at /v1/database/sourcer/route/web/*.
// Every route requires the secret shared with the web app (SOURCER_MCP_SECRET in `x-sourcery-secret`).
// The web server checks who is signed in (Clerk) and whether they are an admin (ADMIN_EMAILS), and
// passes the customer's Clerk user id; `user=*` (admins only, checked by the web server) means everyone.
//
//   GET  /web/runs?user=            runs, newest first (summaries)
//   GET  /web/run?id=               one run with its assembled document, owner and cached lines
//   GET  /web/orders?user=          orders with lines and events, newest first
//   GET  /web/order?id=             one order with lines, events and owner
//   POST /web/orders                {userId, runId, mode, picks, board, destination}: create, priced here
//   POST /web/order/checkout        {id, record}: the Creem checkout the web app created for the order
//   POST /web/order/status          {id, status, detail, actor, paidCents?, supplierOrderId?, lines?, force?}
//   GET  /web/ops                   settings, rescues, integrations and risk findings (admin pages)
//   POST /web/settings, /web/rescue {keys} or {unrescue}
//   POST /web/profile               {userId, destination}
//   GET  /web/export?user=          everything stored for a customer
//   POST /web/account/delete        {userId}: delete the customer's runs and keys, detach their orders
//   GET  /web/credits?user=         {balance, purchased, spent} credits of a customer (one credit = one cent)
//   POST /web/credits               {userId, credits, eventId, reason}: add (or with a negative number
//                                   take) credits once per eventId; {booked: false} for a repeat
//   POST /web/part-chat             {owner_id, context, messages}: queue one part chat turn -> {id};
//                                   409 while the owner has a turn queued or running (chat_tables.ts)
//   GET  /web/part-chat?id=&owner_id=  {status, answer?, error?}; 404 for an unknown id or another owner
import { json, queryParam, fromWeb, forbidden, body, ms, isoOf, ecbRates } from './http_util';
import { parseEcbRates, type Mode } from './pricing';
import { grant, revokeAll } from './access';
import { bookCredits, creditsOf, rescaleCredits } from './credits';
import { createOrder, newOrderId, orderError, orderJson, recordCheckout, setLines, setStatus } from './orders';
import { CHAT_MAX_OPEN, CHAT_OPEN, cleanChatRequest, expireTurn, pruneTurns, turnJson } from './chat_tables';

type Any = any;

export interface WebDeps {
  loadDoc: (db: Any, runId: string) => Any;
  deleteRun: (tx: Any, runId: string) => void;
  opsJson: (db: Any, runId: string | null) => string;
  saveSettings: (tx: Any, a: Any) => void;
  rescueLines: (tx: Any, keys: string[]) => void;
}

const ALL = '*';
const newest = (a: Any, b: Any, f: string) => ms(b[f]) - ms(a[f]);

function runJson(r: Any) {
  return {
    run_id: r.runId, bom_name: r.bomName, status: r.status, n_lines: r.nLines, build_qty: r.buildQty,
    destination: r.destination, source: r.source, owner_id: r.ownerId, cost_usd: r.costUsd, queries_ok: r.queriesOk,
    note: r.note, created_at: isoOf(r.createdAt), finished_at: isoOf(r.finishedAt),
  };
}

const forUser = (rows: Any[], user: string) => (user === ALL ? rows : rows.filter((r: Any) => r.ownerId === user));
const bad = (error: string, status = 400) => json({ error }, status);

export function makeWebHandlers(deps: WebDeps) {
  const guard = (f: (ctx: Any, req: Any) => Any) => (ctx: Any, req: Any) => {
    if (!fromWeb(ctx, req)) return forbidden();
    try {
      return f(ctx, req);
    } catch (e) {
      return bad(orderError(e));
    }
  };

  const runs = guard((ctx, req) => {
    const user = queryParam(req, 'user');
    if (!user) return bad('user parameter missing');
    const limit = Math.min(500, Math.max(1, Number(queryParam(req, 'limit')) || 100));
    return json({
      runs: ctx.withTx((tx: Any) => forUser([...tx.db.run.iter()], user).sort((a, b) => newest(a, b, 'createdAt')).slice(0, limit).map(runJson)),
    });
  });

  const run = guard((ctx, req) => {
    const id = queryParam(req, 'id');
    if (!id) return bad('id parameter missing');
    const out = ctx.withTx((tx: Any) => {
      const r = tx.db.run.runId.find(id);
      if (!r) return null;
      // The lines answered from the line cache, with the age of their offers (cache_tables.ts).
      const cached = [...tx.db.cachedLine.runId.filter(id)].map((c: Any) => ({
        line_id: c.lineId, source_run_id: c.sourceRunId, source_line_id: c.sourceLineId, cached_at: isoOf(c.cachedAt), replayed: c.replayed,
      }));
      return { run: runJson(r), doc: deps.loadDoc(tx.db, id), cached };
    });
    return out ? json(out) : bad('unknown run', 404);
  });

  const orders = guard((ctx, req) => {
    const user = queryParam(req, 'user');
    if (!user) return bad('user parameter missing');
    const limit = Math.min(1000, Math.max(1, Number(queryParam(req, 'limit')) || 200));
    return json({
      orders: ctx.withTx((tx: Any) =>
        forUser([...tx.db.purchaseOrder.iter()], user).sort((a, b) => newest(a, b, 'placedAt')).slice(0, limit).map((o) => orderJson(tx, o))
      ),
    });
  });

  const order = guard((ctx, req) => {
    const id = queryParam(req, 'id');
    if (!id) return bad('id parameter missing');
    const out = ctx.withTx((tx: Any) => {
      const o = tx.db.purchaseOrder.id.find(id);
      return o ? orderJson(tx, o) : null;
    });
    return out ? json({ order: out }) : bad('unknown order', 404);
  });

  const createOrderRoute = guard((ctx, req) => {
    const b = body(req);
    if (!b || typeof b.userId !== 'string' || !b.userId || typeof b.runId !== 'string') return bad('userId and runId are required');
    const picks: Record<string, string> = {};
    for (const [k, v] of Object.entries(b.picks ?? {})) if (/^\d{1,6}$/.test(k) && typeof v === 'string' && v.length <= 120) picks[k] = v;
    const now = ms(ctx.timestamp);
    const id = newOrderId(ctx);
    const rates = ecbRates(ctx, now, parseEcbRates); // outside the transaction
    const made = ctx.withTx((tx: Any) => {
      const doc = deps.loadDoc(tx.db, b.runId);
      const r = createOrder(tx, id, doc, {
        userId: b.userId, runId: b.runId, board: String(b.board ?? ''), mode: b.mode as Mode, picks,
        destination: String(b.destination ?? ''), source: 'web',
      }, now, rates);
      return { order: orderJson(tx, tx.db.purchaseOrder.id.find(id)), unpriced: r.unpriced };
    });
    return json(made);
  });

  const checkout = guard((ctx, req) => {
    const b = body(req);
    if (!b || typeof b.id !== 'string' || !b.record) return bad('id and record are required');
    return json({ order: ctx.withTx((tx: Any) => {
      recordCheckout(tx, b.id, b.record);
      return orderJson(tx, tx.db.purchaseOrder.id.find(b.id));
    }) });
  });

  const status = guard((ctx, req) => {
    const b = body(req);
    if (!b || typeof b.id !== 'string' || typeof b.status !== 'string') return bad('id and status are required');
    const actor = ['customer', 'payment', 'supplier', 'admin', 'system'].includes(b.actor) ? b.actor : 'system';
    return json({ order: ctx.withTx((tx: Any) => {
      if (Array.isArray(b.lines) && b.lines.length) setLines(tx, b.id, b.lines.slice(0, 2000));
      setStatus(tx, b.id, {
        status: b.status, detail: typeof b.detail === 'string' ? b.detail : '', actor,
        checkoutId: typeof b.checkoutId === 'string' ? b.checkoutId.slice(0, 200) : undefined,
        paidCents: Number.isFinite(b.paidCents) && b.paidCents >= 0 ? BigInt(Math.round(b.paidCents)) : undefined,
        supplierOrderId: typeof b.supplierOrderId === 'string' ? b.supplierOrderId.slice(0, 200) : undefined,
        paymentId: typeof b.paymentId === 'string' ? b.paymentId.slice(0, 200) : undefined,
        force: b.force === true && actor === 'admin',
      });
      return orderJson(tx, tx.db.purchaseOrder.id.find(b.id));
    }) });
  });

  const ops = guard((ctx) => json(JSON.parse(ctx.withTx((tx: Any) => deps.opsJson(tx.db, null)))));

  const settings = guard((ctx, req) => {
    const b = body(req);
    if (!b) return bad('settings are required');
    ctx.withTx((tx: Any) => deps.saveSettings(tx, {
      marginPct: Number(b.marginPct), onTimeTarget: Number(b.onTimeTarget), minLines: Number(b.minLines), autoRescueDays: Number(b.autoRescueDays),
    }));
    return json({ ok: true });
  });

  const rescue = guard((ctx, req) => {
    const b = body(req);
    if (b && typeof b.unrescue === 'string') ctx.withTx((tx: Any) => tx.db.rescue.key.delete(b.unrescue));
    else if (b && Array.isArray(b.keys)) ctx.withTx((tx: Any) => deps.rescueLines(tx, b.keys.map(String)));
    else return bad('keys or unrescue is required');
    return json({ ok: true });
  });

  const profile = guard((ctx, req) => {
    const b = body(req);
    if (!b || typeof b.userId !== 'string' || !b.userId || !/^[A-Z]{2}$/.test(String(b.destination))) return bad('userId and destination (ISO country) are required');
    ctx.withTx((tx: Any) => {
      const row = { userId: b.userId, destination: b.destination, updatedAt: tx.timestamp };
      if (tx.db.userProfile.userId.find(b.userId)) tx.db.userProfile.userId.update(row);
      else tx.db.userProfile.insert(row);
    });
    return json({ ok: true });
  });

  const exportData = guard((ctx, req) => {
    const user = queryParam(req, 'user');
    if (!user || user === ALL) return bad('user parameter missing');
    return json(ctx.withTx((tx: Any) => {
      const mine = forUser([...tx.db.run.iter()], user);
      return {
        runs: mine.map((r: Any) => ({
          ...runJson(r),
          lines: [...tx.db.runRequestLine.runId.filter(r.runId)].map((l: Any) => ({
            line_id: l.lineId, mpn: l.mpn, qty_per_board: l.qtyPerBoard, description: l.description ?? null, kind: l.kind,
          })),
        })),
        orders: forUser([...tx.db.purchaseOrder.iter()], user).map((o) => orderJson(tx, o)),
        api_keys: [...tx.db.apiKey.userId.filter(user)].map((k: Any) => ({
          id: k.keyId, name: k.name, prefix: k.prefix, created_at: isoOf(k.createdAt), last_used_at: isoOf(k.lastUsedAt), revoked_at: isoOf(k.revokedAt),
        })),
        profile: tx.db.userProfile.userId.find(user) ? { destination: tx.db.userProfile.userId.find(user).destination } : null,
        credits: creditsOf(tx, user),
      };
    }));
  });

  // Orders are kept for the books but no longer point at the customer; runs, keys and quotes go.
  const deleteAccount = guard((ctx, req) => {
    const b = body(req);
    if (!b || typeof b.userId !== 'string' || !b.userId || b.userId === ALL) return bad('userId is required');
    const user: string = b.userId;
    return json(ctx.withTx((tx: Any) => {
      const runIds = forUser([...tx.db.run.iter()], user).map((r: Any) => r.runId);
      for (const id of runIds) deps.deleteRun(tx, id);
      let orders = 0;
      for (const o of forUser([...tx.db.purchaseOrder.iter()], user)) {
        tx.db.purchaseOrder.id.update({ ...o, ownerId: '' });
        revokeAll(tx, o.id);
        grant(tx, o.id); // the staff keep seeing it
        orders++;
      }
      for (const k of [...tx.db.apiKey.userId.filter(user)]) tx.db.apiKey.keyId.delete(k.keyId);
      for (const q of [...tx.db.agentQuote.userId.filter(user)]) tx.db.agentQuote.quoteId.delete(q.quoteId);
      for (const a of [...tx.db.agentOrder.userId.filter(user)]) tx.db.agentOrder.orderId.update({ ...a, userId: '' });
      tx.db.userProfile.userId.delete(user);
      return { runs: runIds.length, orders };
    }));
  });

  const credits = guard((ctx, req) => {
    const user = queryParam(req, 'user');
    if (!user || user === ALL) return bad('user parameter missing');
    return json(ctx.withTx((tx: Any) => {
      rescaleCredits(tx); // once: balances from before a credit was one cent
      return creditsOf(tx, user);
    }));
  });

  const grantCredits = guard((ctx, req) => {
    const b = body(req);
    const n = Number(b?.credits);
    if (!b || typeof b.userId !== 'string' || !b.userId || b.userId === ALL) return bad('userId is required');
    if (!Number.isInteger(n) || n === 0) return bad('credits must be a whole number other than 0');
    if (typeof b.eventId !== 'string' || !b.eventId || b.eventId.length > 200) return bad('eventId is required');
    return json(ctx.withTx((tx: Any) => {
      const booked = bookCredits(tx, b.userId, b.eventId, n, typeof b.reason === 'string' ? b.reason : 'grant');
      return { booked, ...creditsOf(tx, b.userId) };
    }));
  });

  // Part chat: one turn per question, answered by the chat worker. Free; one open turn per owner.
  const chatAsk = guard((ctx, req) => {
    const b = body(req);
    if (!b || typeof b.owner_id !== 'string' || !b.owner_id || b.owner_id === ALL || b.owner_id.length > 200)
      return bad('owner_id is required');
    const input = cleanChatRequest(b.context, b.messages);
    if (typeof input === 'string') return bad(input);
    const id = `pc-${ctx.newUuidV4().toString()}`;
    const requestJson = JSON.stringify(input);
    return ctx.withTx((tx: Any) => {
      pruneTurns(tx);
      const open = [...tx.db.partChatTurn.ownerId.filter(b.owner_id)].filter((r: Any) => CHAT_OPEN.includes(r.status) && !expireTurn(tx, r));
      if (open.length > 0) return bad('The assistant is still answering your last message. Wait for it, then try again.', 409);
      let waiting = 0;
      for (const s of CHAT_OPEN) waiting += [...tx.db.partChatTurn.status.filter(s)].length;
      if (waiting >= CHAT_MAX_OPEN) return bad('The assistant is busy. Try again in a minute.', 503);
      tx.db.partChatTurn.insert({
        id, ownerId: b.owner_id, status: 'queued', requestJson, answerJson: '', error: '', model: '',
        createdAt: tx.timestamp, updatedAt: tx.timestamp,
      });
      return json({ id });
    });
  });

  const chatTurn = guard((ctx, req) => {
    const id = queryParam(req, 'id');
    const owner = queryParam(req, 'owner_id');
    if (!id || !owner) return bad('id and owner_id parameters are required');
    const out = ctx.withTx((tx: Any) => {
      const r = tx.db.partChatTurn.id.find(id);
      if (!r || r.ownerId !== owner) return null;
      expireTurn(tx, r);
      return turnJson(tx.db.partChatTurn.id.find(id));
    });
    return out ? json(out) : bad('unknown part chat turn', 404);
  });

  return { chatAsk, chatTurn, credits, grantCredits, runs, run, orders, order, createOrder: createOrderRoute, checkout, status, ops, settings, rescue, profile, exportData, deleteAccount };
}
