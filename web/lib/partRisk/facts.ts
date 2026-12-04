// Builds the facts about one part from the run document line, or from what the browser sent.

import type { RunLine, RunOffer } from "../sourcer/doc";
import { buyQuantity } from "../sourcer/pricing";
import type { FactOffer, LineFacts, PartRiskRequest } from "./types";

const str = (v: unknown, max = 300) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** One offer as a fact, priced for buying the whole need from it (as the order would). */
const offerOf = (o: RunOffer, needQty: number): FactOffer => {
  const buy = buyQuantity(needQty, {
    moq: o.moq, orderMultiple: o.order_multiple, fullReelQty: o.full_reel_qty, breaks: o.price_breaks, stock: o.stock,
    fallbackPrice: o.unit_price_at_need,
  });
  return {
    seller: o.seller,
    sellerClass: o.seller_class,
    stock: o.stock ?? null,
    unitPrice: buy?.unitPrice ?? o.unit_price_at_need ?? null,
    currency: o.currency,
    moq: o.moq ?? undefined,
    orderMultiple: o.order_multiple ?? undefined,
    buyQty: buy?.qty,
    total: buy ? Math.round(buy.total * 100) / 100 : undefined,
    eta: o.delivery?.eta_earliest ?? undefined,
    shipsFrom: o.delivery?.ships_from ?? undefined,
    basis: o.delivery?.basis ?? undefined,
    url: o.links?.source_url ?? undefined,
    offeredMpn: o.offered_mpn ?? undefined,
    supplierPn: o.supplier_pn ?? undefined,
  };
};

export function factsFromRun(found: RunLine, req: PartRiskRequest): LineFacts {
  const id = found.identity ?? {};
  return {
    part: found.mpn,
    needQty: found.need_qty,
    category: str(req.line.category),
    pkg: str(req.line.pkg),
    refs: req.line.refs?.slice(0, 40),
    manufacturer: str(id.manufacturer),
    orderableMpn: str(id.orderable_mpn),
    package: str(id.package),
    function: str(id.function),
    lifecycle: str(id.lifecycle)?.toUpperCase(),
    datasheetUrl: str(id.datasheet_url, 1000),
    productUrl: str(id.product_url, 1000),
    verdict: str(found.verdict?.verdict),
    best: str(found.verdict?.best?.seller),
    offers: (found.offers ?? []).map((o) => offerOf(o, found.need_qty)),
    alternatives: (found.alternatives ?? []).map((a) => ({
      mpn: a.mpn,
      manufacturer: str(a.manufacturer),
      dropIn: a.drop_in,
      package: str(a.package),
      differences: str(a.differences, 600),
      compatibility: str(a.compatibility, 600),
      sellers: new Set((a.offers ?? []).map((o) => o.seller)).size,
      stock: (a.offers ?? []).reduce((s, o) => s + (o.stock ?? 0), 0),
    })),
    fromRun: true,
  };
}

/** Without a readable run: only what the browser sent, sanitized. */
export function factsFromRequest(req: PartRiskRequest): LineFacts {
  const p = req.progress;
  return {
    part: str(req.line.val, 120) ?? "",
    needQty: Math.max(1, Math.round(num(req.line.qty) ?? 1)),
    category: str(req.line.category),
    pkg: str(req.line.pkg),
    refs: Array.isArray(req.line.refs) ? req.line.refs.filter((r) => typeof r === "string").slice(0, 40) : undefined,
    manufacturer: str(p?.manufacturer),
    orderableMpn: str(p?.orderableMpn),
    package: str(p?.package),
    function: str(p?.function),
    lifecycle: str(p?.lifecycle),
    datasheetUrl: str(p?.datasheetUrl, 1000),
    productUrl: str(p?.productUrl, 1000),
    verdict: str(p?.verdict),
    best: str(p?.best),
    offers: [],
    alternatives: (Array.isArray(p?.alternatives) ? p.alternatives : []).slice(0, 10).map((a) => ({
      mpn: str(a?.mpn, 120) ?? "",
      manufacturer: str(a?.manufacturer),
      dropIn: str(a?.dropIn) ?? "unverified",
      package: str(a?.package),
      differences: str(a?.differences, 600),
      compatibility: str(a?.compatibility, 600),
      sellers: a?.offer ? 1 : 0,
      stock: 0,
    })),
    fromRun: false,
  };
}

/** The facts as compact text for the model prompt. */
export function factsPrompt(f: LineFacts): string {
  const lines: string[] = [
    `Part as written in the BOM: ${f.part}${f.category ? ` (${f.category})` : ""}${f.pkg ? `, footprint ${f.pkg}` : ""}`,
    `Quantity needed: ${f.needQty}`,
  ];
  const ident = [
    f.manufacturer && `manufacturer ${f.manufacturer}`,
    f.orderableMpn && `orderable MPN ${f.orderableMpn}`,
    f.package && `package ${f.package}`,
    f.function && `function ${f.function}`,
    f.lifecycle && `lifecycle ${f.lifecycle}`,
  ].filter(Boolean);
  lines.push(ident.length ? `Identified as: ${ident.join(", ")}` : "Identity: not identified by the sourcing run.");
  if (f.datasheetUrl) lines.push(`Datasheet URL: ${f.datasheetUrl}`);
  if (f.productUrl) lines.push(`Product page: ${f.productUrl}`);
  if (f.verdict) lines.push(`Sourcing verdict: ${f.verdict}${f.best ? `, best buy at ${f.best}` : ""}`);
  if (!f.fromRun) lines.push("Offers: not available (the sourcing run could not be read); find availability yourself.");
  else if (!f.offers.length) lines.push("Offers: the sourcing run found none.");
  else {
    const sellers = new Set(f.offers.map((o) => o.seller));
    const brokers = new Set(f.offers.filter((o) => /broker/i.test(o.sellerClass)).map((o) => o.seller));
    const stock = f.offers.reduce((s, o) => s + (o.stock ?? 0), 0);
    lines.push(
      `Offers: ${f.offers.length} from ${sellers.size} sellers (${brokers.size} brokers), total listed stock ${stock}:`,
      ...f.offers.slice(0, 40).map(
        (o) =>
          `- ${o.seller} [${o.sellerClass}] stock ${o.stock ?? "?"}, ${o.unitPrice ?? "?"} ${o.currency}/pc${o.moq ? `, MOQ ${o.moq}` : ""}` +
          `${o.orderMultiple ? `, multiples of ${o.orderMultiple}` : ""}` +
          `${o.buyQty != null && o.total != null ? `, buying ${o.buyQty} pcs costs ${o.total} ${o.currency}` : ""}` +
          `${o.eta ? `, earliest ${o.eta}` : ""}${o.shipsFrom ? ` from ${o.shipsFrom}` : ""}${o.basis ? ` (${o.basis})` : ""}` +
          `${o.offeredMpn ? `, sells ${o.offeredMpn}` : ""}`,
      ),
    );
  }
  if (f.alternatives.length)
    lines.push(
      "Replacements the run found:",
      ...f.alternatives.map(
        (a) =>
          `- ${a.mpn}${a.manufacturer ? ` (${a.manufacturer})` : ""}, ${a.dropIn}${a.package ? `, ${a.package}` : ""}` +
          `, ${a.sellers} sellers, stock ${a.stock}${a.differences ? `; differs: ${a.differences}` : ""}`,
      ),
    );
  return lines.join("\n");
}
