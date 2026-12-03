// Purchase orders placed by the web app after a sourcing run, and their lines. Reducers and the
// `/route/orders` HTTP route are in index.ts. Payment (Creem) and the supplier order (Mouser) happen
// on the web server; these tables record what was ordered and how far it got.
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
    qty: t.u32(),
    supplier: t.string(),
    supplierPn: t.string(), // the supplier's order code, '' if unknown
    unitPriceEur: t.f64(),
    leadDays: t.u32(),
    sourceUrl: t.string(), // offer page, '' if unknown
    status: t.string(), // pending | ordered | skipped | failed
    supplierOrderId: t.string(), // the supplier's order number, '' until ordered
    detail: t.string(),
  }
);

export const ORDER_MODES = ['cheapest', 'best', 'fastest'];
// Forward chain of an order; `failed` and `cancelled` can follow any status that is not final.
export const ORDER_FLOW = ['placed', 'priced', 'paid', 'ordering', 'ordered'];
export const ORDER_FINAL = ['ordered', 'failed', 'cancelled'];
export const ORDER_STATUSES = [...ORDER_FLOW, 'failed', 'cancelled'];
export const LINE_STATUSES = ['pending', 'ordered', 'skipped', 'failed'];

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

export const orderTables = { purchaseOrder, purchaseOrderLine, creemEvent };
