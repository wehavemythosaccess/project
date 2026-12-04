// Purchase orders placed by the web app after a sourcing run, and their lines. Orders are created
// and moved through the web routes (web_routes.ts, orders.ts); the reducers in index.ts are for the
// worker and the CLI. Payment (Creem) and the supplier order (Mouser) happen on the web server;
// these tables record what was ordered and how far it got. Each customer sees only their own rows
// (row-level security in access.ts).
import { table, t } from 'spacetimedb/server';

// One customer order. `status` only moves forward, see ORDER_FLOW.
export const purchaseOrder = table(
  { name: 'purchase_order', public: true },
  {
    id: t.string().primaryKey(), // chosen by the caller, for example the web app's order id
    runId: t.string(), // sourcing run the order was built from, '' when there was none
    board: t.string(), // board name, for display
    mode: t.string(), // cheapest | best | fastest
    status: t.string(), // placed | priced | paid | ordering | ordered | failed | cancelled
    totalCents: t.u64(), // order total in `currency` cents, as quoted to the customer
    currency: t.string(), // EUR
    checkoutId: t.string(), // Creem checkout id, '' until known
    detail: t.string(), // last message from payment or supplier, '' if none
    placedAt: t.timestamp(),
    updatedAt: t.timestamp(),
    cartKey: t.option(t.string()), // supplier cart the worker priced the order in, set by set_order_priced
    cartTotalCents: t.option(t.u64()), // what that cart costs, in `currency` cents
    extraCents: t.u64(), // shipping and other extras on top of the cart, 0 until priced
    // Added later, so at the end and with defaults (deploy/README.md, "Schema changes").
    ownerId: t.string().default(''), // Clerk user id of the customer, '' for orders placed before owners were stored
    destination: t.string().default(''), // ISO country the order ships to
    source: t.string().default(''), // web | mcp | '' (reducer)
    checkoutUrl: t.string().default(''), // Creem checkout link, so the customer can come back to pay
    chargedCents: t.u64().default(0n), // what the Creem checkout asks before a promo code, 0 until known
    paidCents: t.u64().default(0n), // what Creem reports as paid, 0 until paid
    promoCode: t.string().default(''),
    discountPct: t.f64().default(0), // percent the promo code takes off chargedCents
    supplierOrderId: t.string().default(''), // the supplier's order number (Mouser), '' until submitted
    paymentId: t.string().default(''), // Creem's order id of the payment (refunds need it), '' until paid
  }
);

// One line of an order. `key` is `<orderId>:<lineIndex>`, the same key as `rescue.key` and as the
// `ref` of risk findings of scope `orders`.
export const purchaseOrderLine = table(
  { name: 'purchase_order_line', public: true },
  {
    key: t.string().primaryKey(), // `<orderId>:<lineIndex>`
    orderId: t.string().index('btree'),
    lineIndex: t.u32(), // position in the `lines_json` array of place_order
    part: t.string(), // part as shown to the customer
    mpn: t.string(), // manufacturer part number, '' if unknown
    qty: t.u32(), // pieces bought from the supplier, at least the need
    supplier: t.string(),
    supplierPn: t.string(), // the supplier's order code, '' if unknown
    unitPriceEur: t.f64(),
    leadDays: t.u32(),
    sourceUrl: t.string(), // offer page, '' if unknown
    status: t.string(), // pending | ordered | skipped | failed
    supplierOrderId: t.string(), // the supplier's order number, '' until ordered
    detail: t.string(),
    category: t.string().default(''), // Capacitor, IC, ... as in the BOM, '' if unknown
    origin: t.string().default(''), // where the offer ships from, '' if unknown
    needQty: t.u32().default(0), // pieces the boards need; `qty` is what is bought (MOQ, order multiple, price break); 0 on older lines
  }
);

// What happened to an order, oldest first: every status change, the checkout, admin overrides.
// The customer's timeline and the admin order page read it.
export const orderEvent = table(
  { name: 'order_event' },
  {
    id: t.u64().primaryKey().autoInc(),
    orderId: t.string().index('btree'),
    status: t.string(), // status after the event
    detail: t.string(),
    actor: t.string(), // customer | payment | supplier | admin | worker | system
    at: t.timestamp(),
  }
);

export const ORDER_MODES = ['cheapest', 'best', 'fastest'];
// Forward chain of an order; `failed` and `cancelled` can follow any status that is not final.
export const ORDER_FLOW = ['placed', 'priced', 'paid', 'ordering', 'ordered'];
export const ORDER_FINAL = ['ordered', 'failed', 'cancelled'];
export const ORDER_STATUSES = [...ORDER_FLOW, 'failed', 'cancelled'];
export const LINE_STATUSES = ['pending', 'ordered', 'delivered', 'skipped', 'failed'];

// Raw Creem webhook deliveries, stored by the `/route/creem-webhook` handler without checking the
// signature (the secret lives only on the worker). Private: the worker reads unhandled events
// through the view `creem_event_queue` (index.ts), which is empty for every other identity.
export const creemEvent = table(
  { name: 'creem_event' },
  {
    id: t.string().primaryKey(), // Creem event id, the `id` of the JSON body
    body: t.string(), // request body, verbatim
    signature: t.string(), // `creem-signature` header, '' if absent
    receivedAt: t.timestamp(),
    handled: t.bool(),
  }
);

export const orderTables = { purchaseOrder, purchaseOrderLine, creemEvent, orderEvent };
