"use client";

import { useMemo, useState } from "react";
import { EUROPE, GRID } from "@/lib/europe-dots";
import type { Order, SupplierStats } from "@/lib/orders";
import { ORIGINS, centerPlan, regionViews, type RegionView } from "@/lib/regions";

const CELL = 16;
const WIDTH = GRID.cols * CELL;
const HEIGHT = GRID.rows * CELL;
/** Kilometres to map units: one row of the grid is `dLat` degrees, a degree of latitude is 111 km. */
const PX_PER_KM = CELL / (GRID.dLat * 111);

const x = (lon: number) => ((lon - GRID.lon0) / GRID.dLon) * CELL + CELL / 2;
const y = (lat: number) => ((GRID.lat0 - lat) / GRID.dLat) * CELL + CELL / 2;

// The land, as one path of small dots. Built once.
const LAND = EUROPE.flatMap((row, j) =>
  [...row].map((cell, i) => (cell === "#" ? `M${i * CELL + CELL / 2 - 2.2},${j * CELL + CELL / 2}a2.2,2.2 0 1,0 4.4,0a2.2,2.2 0 1,0 -4.4,0` : "")),
).join("");

type Layer = "time" | "cost" | "center";
type Tone = "good" | "warn" | "bad";

const LAYERS: [Layer, string][] = [
  ["time", "Delivery time"],
  ["cost", "Cost"],
  ["center", "Supply center"],
];

const eur = (v: number) => `€${Math.round(v).toLocaleString("en-GB")}`;
const days = (v: number) => `${v.toFixed(1)} d`;
const more = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(Math.round(v * 100))}%`;
const city = (name: string) => name.split(",")[0];

const timeTone = (r: RegionView): Tone => (r.days > 8 ? "bad" : r.days > 4 ? "warn" : "good");
const costTone = (r: RegionView): Tone => (r.premium > 0.6 ? "bad" : r.premium > 0.15 ? "warn" : "good");

// Which side of its marker a label sits on, so neighbouring cities do not collide.
const LEFT = new Set(["Lyon", "Zürich", "Zurich"]);

/**
 * A supplier's regions on a dotted map of Europe: where delivery is slow, where customers
 * pay too much, and where a supply center would close the gap.
 */
export default function SupplierMap({ orders, you }: { orders: Order[]; you: SupplierStats }) {
  const [layer, setLayer] = useState<Layer>("time");
  const regions = useMemo(() => regionViews(orders, you.supplier), [orders, you.supplier]);
  const plan = useMemo(() => centerPlan(regions), [regions]);

  const slowest = [...regions].sort((a, b) => b.days - a.days)[0];
  const priciest = [...regions].sort((a, b) => b.premium - a.premium)[0];
  const maxSpend = Math.max(1, ...regions.map((r) => r.spend));
  const origin = ORIGINS[you.origin];

  // A blackspot stands out from the supplier's own average, not only from a fixed limit.
  const meanDays = regions.reduce((sum, r) => sum + r.days * r.lines, 0) / Math.max(1, regions.reduce((sum, r) => sum + r.lines, 0));
  const meanPremium = regions.reduce((sum, r) => sum + r.premium, 0) / Math.max(1, regions.length);
  const stands = (r: RegionView) =>
    layer === "time"
      ? timeTone(r) !== "good" && r.days >= meanDays * 1.15
      : layer === "cost"
        ? costTone(r) !== "good" && r.premium >= meanPremium + 0.15
        : false;

  const rows = regions
    .map((r) => {
      const withCenter = plan?.regions.find((p) => p.name === r.name);
      if (layer === "time") return { r, tone: timeTone(r), value: days(r.days), sort: r.days, note: `${Math.round(r.lateShare * 100)}% of lines late` };
      if (layer === "cost") return { r, tone: costTone(r), value: more(r.premium), sort: r.premium, note: `${eur(r.spend)} order volume` };
      const saved = withCenter ? withCenter.daysNow - withCenter.daysWith : 0;
      return {
        r,
        tone: (saved >= 1 ? "good" : "warn") as Tone,
        value: withCenter && saved >= 1 ? `−${saved.toFixed(0)} d` : "no change",
        sort: saved,
        note: withCenter ? `${days(withCenter.daysNow)} now, ${withCenter.daysWith} d from the center` : "No center suggested",
      };
    })
    .sort((a, b) => b.sort - a.sort);

  const caption =
    layer === "time"
      ? "Average days from order to arrival, delays included. A pulsing region is a blackspot: well above your own average."
      : layer === "cost"
        ? "What customers paid above the cheapest offer for the same parts, express reorders of late lines included."
        : plan
          ? `Ground delivery from ${city(plan.name)}: one day to pack, then 600 km a day. Chosen from five logistics cities by days saved.`
          : `No center pays off: you already reach every region in ${days(you.avgLeadDays)} on average.`;

  return (
    <div className="smap" data-layer={layer}>
      <div className="smap-bar">
        <p className="smap-name">
          <span className="smap-mark" aria-hidden>
            S
          </span>
          {you.supplier} <span>· regions</span>
        </p>
        <div className="smap-seg" role="tablist" aria-label="Map layer">
          {LAYERS.map(([key, label]) => (
            <button key={key} role="tab" aria-selected={key === layer} className={key === layer ? "on" : undefined} onClick={() => setLayer(key)}>
              {label}
            </button>
          ))}
        </div>
        <span className="smap-sample">Sample data</span>
      </div>

      <dl className="smap-stats">
        <div>
          <dt>Slowest region</dt>
          <dd>
            {slowest ? city(slowest.name) : "–"} <span>{slowest && days(slowest.days)}</span>
          </dd>
        </div>
        <div>
          <dt>Most expensive region</dt>
          <dd>
            {priciest ? city(priciest.name) : "–"} <span>{priciest && more(priciest.premium)}</span>
          </dd>
        </div>
        <div>
          <dt>Suggested supply center</dt>
          <dd>
            {plan ? city(plan.name) : "None needed"} <span>{plan && `−${plan.daysSaved.toFixed(1)} d per line`}</span>
          </dd>
        </div>
      </dl>

      <div className="smap-body">
        <div className="smap-map">
          <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={`Map of Europe with the regions ${you.supplier} delivers to`}>
            <path className="smap-land" d={LAND} />

            {origin && (
              <g className="smap-origin" transform={`translate(${x(origin[1])} ${y(origin[0])})`}>
                <rect x="-6" y="-6" width="12" height="12" rx="2" />
                <text x="14" y="5">Ships from {city(you.origin)}</text>
              </g>
            )}

            {/* Re-keyed so markers replay their entrance when the supplier or the layer changes. */}
            <g key={`${you.supplier}-${layer}`}>
              {layer === "center" && plan && (
                <g className="smap-center" transform={`translate(${x(plan.lon)} ${y(plan.lat)})`}>
                  <circle className="smap-reach" r={plan.reachKm * PX_PER_KM + 14} />
                  <path className="smap-pin" d="M0,-30c-8.5,0 -15,6.5 -15,14.6c0,10 15,24 15,24s15,-14 15,-24c0,-8.1 -6.5,-14.6 -15,-14.6z" />
                  <circle className="smap-pin-eye" cy="-15" r="5" />
                  <text x="22" y="-12">{city(plan.name)}</text>
                  <text className="smap-sub" x="22" y="6">
                    suggested center
                  </text>
                </g>
              )}

              {rows.map(({ r, tone, value }, i) => {
                const left = LEFT.has(city(r.name));
                const size = 9 + (r.spend / maxSpend) * 9;
                return (
                  <g key={r.name} className={`smap-region ${tone}`} transform={`translate(${x(r.lon)} ${y(r.lat)})`} style={{ "--i": i } as React.CSSProperties}>
                    {stands(r) && <circle className="smap-ring" r={size} />}
                    <circle className="smap-spot" r={size} />
                    <text x={left ? -size - 8 : size + 8} y="-2" textAnchor={left ? "end" : "start"}>
                      {city(r.name)}
                    </text>
                    <text className="smap-sub" x={left ? -size - 8 : size + 8} y="15" textAnchor={left ? "end" : "start"}>
                      {value}
                    </text>
                  </g>
                );
              })}
            </g>
          </svg>
          {!origin && <p className="smap-from">Ships from {you.origin}</p>}
        </div>

        <div className="smap-side">
          <p className="smap-side-title">
            {layer === "time" ? "Slowest regions first" : layer === "cost" ? "Most expensive regions first" : "Days saved per region"}
          </p>
          <ul key={`${you.supplier}-${layer}`}>
            {rows.map(({ r, tone, value, note }, i) => (
              <li key={r.name} className={tone} style={{ "--i": i } as React.CSSProperties}>
                <i aria-hidden />
                <span>
                  <strong>{r.name}</strong>
                  <em>{note}</em>
                </span>
                <b>{value}</b>
              </li>
            ))}
          </ul>
          <p className="smap-caption">{caption}</p>
          <ul className="smap-key">
            <li className="good">
              <i aria-hidden />
              {layer === "time" ? "up to 4 days" : layer === "cost" ? "up to 15% more" : "faster with a center"}
            </li>
            <li className="warn">
              <i aria-hidden />
              {layer === "time" ? "up to 8 days" : layer === "cost" ? "up to 60% more" : "no change"}
            </li>
            {layer !== "center" && (
              <li className="bad">
                <i aria-hidden />
                {layer === "time" ? "over 8 days" : "over 60% more"}
              </li>
            )}
            {layer !== "center" && (
              <li className="pulse">
                <i aria-hidden />
                well above your average
              </li>
            )}
          </ul>
        </div>
      </div>
    </div>
  );
}
