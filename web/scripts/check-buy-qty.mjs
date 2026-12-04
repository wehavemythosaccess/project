// Checks the buy-quantity rule of lib/sourcer/pricing.ts (a copy of sourcer-backend/module/src/pricing.ts).
// Run from web/: node scripts/check-buy-qty.mjs (Node 22.18+ or 24, which strip the TypeScript types).
import assert from "node:assert/strict";
import { buyQuantity, planOrder, plansFor } from "../lib/sourcer/pricing.ts";

const breaks = (s) => s.split(";").map((x) => ({ qty: Number(x.split("=")[0]), price: Number(x.split("=")[1]) }));
const cases = [
  ["need 20, MOQ 100", 20, { moq: 100, breaks: breaks("100=0.05;1000=0.03"), stock: 5000 }, { qty: 100, unitPrice: 0.05 }],
  ["need 90, break at 100 cheaper in total", 90, { breaks: breaks("1=0.20;10=0.10;100=0.05"), stock: 5000 }, { qty: 100, unitPrice: 0.05 }],
  ["need 90, break at 100 but stock 95", 90, { breaks: breaks("1=0.20;10=0.10;100=0.05"), stock: 95 }, { qty: 90, unitPrice: 0.1 }],
  ["need 20, larger break dearer in total", 20, { breaks: breaks("1=0.40;10=0.30;100=0.08"), stock: 5000 }, { qty: 20, unitPrice: 0.3 }],
  ["need 30, reel of 2500", 30, { moq: 2500, orderMultiple: 2500, breaks: breaks("2500=0.01;5000=0.008"), stock: 20000 }, { qty: 2500, unitPrice: 0.01 }],
  ["need 3000, reel of 2500 (two reels, break at 5000)", 3000, { orderMultiple: 2500, breaks: breaks("2500=0.01;5000=0.008") }, { qty: 5000, unitPrice: 0.008 }],
  ["need 30, full reels of 4000 only", 30, { fullReelQty: 4000, breaks: breaks("1=0.02") }, { qty: 4000, unitPrice: 0.02 }],
  ["need 31, multiples of 10, no MOQ", 31, { orderMultiple: 10, breaks: breaks("1=0.05") }, { qty: 40, unitPrice: 0.05 }],
  ["need 7, no MOQ, no breaks", 7, { fallbackPrice: 2.5 }, { qty: 7, unitPrice: 2.5 }],
  ["no price", 7, { breaks: [] }, null],
];
for (const [name, need, terms, want] of cases) {
  const got = buyQuantity(need, terms);
  const show = got && { qty: got.qty, unitPrice: got.unitPrice, total: +got.total.toFixed(4) };
  console.log(`${name.padEnd(52)} -> ${JSON.stringify(show)}`);
  if (want === null) assert.equal(got, null);
  else assert.deepEqual({ qty: got.qty, unitPrice: got.unitPrice }, want, name);
}

// A whole line: the MOQ-100 reel at 5.00 beats cut tape at 20 x 0.30 = 6.00, the seller with too
// little stock for its buy quantity is left out, and the order is charged for what is bought.
const offer = (seller, stock, moq, pb, extra = {}) => ({
  seller, seller_class: "standard", stock, currency: "EUR", unit_price_at_need: null, moq, price_breaks: breaks(pb),
  delivery: { eta_earliest: "2026-12-10", ships_from: "DE" }, ...extra,
});
const line = {
  line_id: 1, mpn: "PARTA", need_qty: 20,
  offers: [
    offer("Mouser", 5000, 100, "100=0.05;1000=0.03"),
    offer("DigiKey", 5000, 1, "1=0.40;10=0.30;100=0.08", { delivery: { eta_earliest: "2026-12-08", ships_from: "US" } }),
    offer("TME", 60, 100, "100=0.01"),
  ],
};
const today = Date.parse("2026-12-04");
const plans = plansFor(line, today, {});
for (const m of ["cheapest", "best", "fastest"]) {
  const p = plans[m];
  console.log(`plan ${m.padEnd(8)} -> ${p.supplier} buys ${p.buyQty} of ${p.needQty} at ${p.unitPrice} = ${p.total.toFixed(2)} EUR`);
}
assert.equal(plans.cheapest.supplier, "Mouser"); // TME is cheaper but has 60 in stock for a buy of 100
assert.equal(plans.cheapest.buyQty, 100);
assert.equal(plans.fastest.supplier, "DigiKey");
const order = planOrder([line], "complete", "cheapest", {}, today, {});
console.log(`order cheapest -> qty ${order.lines[0].qty}, need ${order.lines[0].needQty}, total ${order.totalEur} EUR`);
assert.equal(order.lines[0].qty, 100);
assert.equal(order.lines[0].needQty, 20);
assert.equal(order.totalEur, 5);
console.log("all buy-quantity checks passed");
