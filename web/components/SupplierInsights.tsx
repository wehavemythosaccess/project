"use client";

import Link from "next/link";
import { useState } from "react";
import { eur0 as eur, pct } from "@/lib/format";
import SupplierMap from "./SupplierMap";
import { useInView } from "./useInView";
import { useSampleData } from "./useSampleData";

/**
 * What a supplier gets from Sourcery, shown with the example orders: where they stand
 * against peers, which lines slipped and what that cost, and what we advise them to change.
 */
export default function SupplierInsights() {
  const { ref, inView, seen } = useInView<HTMLDivElement>(0.1);
  const data = useSampleData();
  const [picked, setPicked] = useState<string | null>(null);

  const stats = data?.stats ?? [];
  // Start with the supplier that has the most to gain: the lowest on-time share.
  const you = stats.find((s) => s.supplier === picked) ?? stats[stats.length - 1];
  const fastest = [...stats].sort((a, b) => a.avgLeadDays - b.avgLeadDays)[0];
  const advice = data?.advice.filter((a) => a.supplier === you?.supplier) ?? [];
  const tip = advice.find((a) => a.kind === "opportunity") ?? advice[0];
  const slowest = Math.max(1, ...stats.map((s) => s.avgLeadDays));
  const peers = stats.filter((s) => s !== you);

  return (
    <div className="sup" ref={ref} data-seen={seen && data !== null} data-live={inView}>
      <div className="sup-pick" role="tablist" aria-label="Example supplier">
        <span>View as</span>
        {stats.map((s) => (
          <button key={s.supplier} role="tab" aria-selected={s === you} className={s === you ? "on" : undefined} onClick={() => setPicked(s.supplier)}>
            {s.supplier}
          </button>
        ))}
      </div>

      {you && data && <SupplierMap orders={data.orders} you={you} />}

      {/* Re-keyed per supplier so the cards replay their entrance on a switch. */}
      <div className="sup-cards" key={you?.supplier ?? "loading"}>
        <article className="sup-card">
          <p className="sup-kicker">Benchmark</p>
          <h3>{you ? `${pct(you.onTime)} of your lines arrive on time` : "On-time share"}</h3>
          <ul className="sup-bars">
            {stats.map((s, i) => (
              <li key={s.supplier} className={s === you ? "you" : undefined}>
                <span>{s === you ? "You" : `Peer ${"ABCDEFG"[peers.indexOf(s)]}`}</span>
                <span className="sup-track">
                  <i style={{ "--w": s.onTime, "--i": i } as React.CSSProperties} />
                </span>
                <b>{pct(s.onTime)}</b>
              </li>
            ))}
          </ul>
          <p className="sup-foot">Peers stay anonymous. You see where you rank, not who is ahead.</p>
        </article>

        <article className="sup-card">
          <p className="sup-kicker">Slipped lines</p>
          <h3>
            {you?.lateLines
              ? `${you.lateLines} of ${you.lines} lines missed their date`
              : "No line missed its date"}
          </h3>
          {you?.lateLines ? (
            <>
              <ul className="sup-parts">
                {you.lateParts.slice(0, 4).map((part, i) => (
                  <li key={part} style={{ "--i": i } as React.CSSProperties}>
                    <span>{part}</span>
                    <em>late</em>
                  </li>
                ))}
              </ul>
              <p className="sup-foot">
                {you.rescuedLines} were reordered elsewhere by express, at a cost of {eur(you.rescueSpend)}. Average
                slip: {you.avgDelayDays.toFixed(1)} days.
              </p>
            </>
          ) : (
            <p className="sup-foot">Every promised date in this data was kept.</p>
          )}
        </article>

        <article className="sup-card advice">
          <p className="sup-kicker">Our advice</p>
          <h3>{tip?.title ?? "Within target on every measure"}</h3>
          {you && fastest && (
            <ul className="sup-lead">
              <li>
                <span>Your lead time</span>
                <span className="sup-track">
                  <i style={{ "--w": you.avgLeadDays / slowest, "--i": 0 } as React.CSSProperties} />
                </span>
                <b>{you.avgLeadDays.toFixed(1)} d</b>
              </li>
              <li className="best">
                <span>Fastest in the network</span>
                <span className="sup-track">
                  <i style={{ "--w": fastest.avgLeadDays / slowest, "--i": 2 } as React.CSSProperties} />
                </span>
                <b>{fastest.avgLeadDays.toFixed(1)} d</b>
              </li>
            </ul>
          )}
          <p className="sup-foot">{tip ? `${tip.evidence} ${tip.action}` : "Nothing to fix. Keep the dates you quote and the index keeps routing orders to you."}</p>
        </article>
      </div>

      <div className="sup-end">
        <Link className="pro-btn" href={you ? `/example/suppliers#${encodeURIComponent(you.supplier)}` : "/example/suppliers"}>
          See the example supplier report
        </Link>
        <span>Example data with fictional customers. Advice follows fixed rules you can read in the example control center.</span>
      </div>
    </div>
  );
}
