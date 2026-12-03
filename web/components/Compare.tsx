"use client";

import { useState } from "react";

type Row = readonly [topic: string, without: string, withUs: string, state: string];

// `state` says how real each feature is today.
const SIDES = {
  builders: {
    label: "I build hardware",
    title: "One order for everything on the board.",
    without: "Buying parts yourself",
    rows: [
      ["Ordering", "A cart per distributor, filled part by part", "The whole board in one order", "In demo"],
      ["Price or speed", "Compare tabs and shipping tables by hand", "Cheapest, best or fastest, per order", "In demo"],
      ["Supply risk", "You find out when a part is out of stock", "A reliability index per component, built on Keenable", "Simulated"],
      ["Tracking", "One tracking page per parcel", "One list, each line on track or late", "In demo"],
      ["Late parts", "The build waits", "Rescue order by express before it stalls", "In demo"],
      ["Guarantee", "None", "Money back when a part misses its date", "Planned"],
    ] as Row[],
  },
  suppliers: {
    label: "I supply parts",
    title: "The orders you never get to see.",
    without: "Selling on your own",
    rows: [
      ["Demand", "You see the orders you won", "Order lines across distributors, by part and region", "Sample data"],
      ["Delivery", "Complaints, weeks later", "Your on-time share against anonymous peers", "In control center"],
      ["Lost orders", "Invisible", "Which late lines were reordered elsewhere, and what it cost", "In control center"],
      ["Where to stock", "A guess", "Hub suggestions from the routes orders really take", "In control center"],
      ["Winning orders", "Compete on list price", "Kept dates raise your index and your share of orders", "Planned"],
      ["Consulting", "None", "A report per supplier with the changes that pay off", "Planned"],
    ] as Row[],
  },
} as const;

type Side = keyof typeof SIDES;

/** The comparison table, switchable between the two audiences. */
export default function Compare() {
  const [side, setSide] = useState<Side>("builders");
  const { title, without, rows } = SIDES[side];

  return (
    <>
      <p className="eyebrow center">Why teams switch</p>
      <h2 className="center">{title}</h2>
      <div className="side-switch" role="tablist" aria-label="Audience">
        {(Object.keys(SIDES) as Side[]).map((key) => (
          <button key={key} role="tab" aria-selected={key === side} className={key === side ? "on" : undefined} onClick={() => setSide(key)}>
            {SIDES[key].label}
          </button>
        ))}
      </div>
      <div className="compare" role="table" key={side}>
        <div className="compare-row compare-head" role="row">
          <span role="columnheader" />
          <span role="columnheader">{without}</span>
          <span role="columnheader" className="with">
            With Sourcery
          </span>
        </div>
        {rows.map(([topic, alone, withUs, state], i) => (
          <div key={topic} className="compare-row swap" role="row" style={{ "--i": i } as React.CSSProperties}>
            <strong role="rowheader">{topic}</strong>
            <span role="cell" className="alone">
              {alone}
            </span>
            <span role="cell" className="ours">
              {withUs}
              <em>{state}</em>
            </span>
          </div>
        ))}
      </div>
    </>
  );
}
