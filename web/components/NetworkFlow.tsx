"use client";

import { useEffect, useState } from "react";
import { useInView } from "./useInView";
import { useSampleData } from "./useSampleData";

// Layout of the diagram, in viewBox units (1000 × 440).
const ROWS = [70, 170, 270, 370];
const HUB = { x: 500, y: 220 };
const BOARDS = ["Motor driver", "Flight controller", "Gripper controller", "Power stage"];
const SUPPLIERS = [
  ["LCSC", "Shenzhen"],
  ["DigiKey", "Thief River Falls"],
  ["TME", "Łódź"],
  ["Mouser", "Mansfield"],
] as const;

const inbound = (y: number) => `M225,${y} C340,${y} 370,${HUB.y} 452,${HUB.y}`;
const outbound = (y: number) => `M548,${HUB.y} C630,${HUB.y} 660,${y} 775,${y}`;

/** Counts up to `target` once `run` turns true; jumps straight there under reduced motion. */
function useCountUp(target: number, run: boolean) {
  const [value, setValue] = useState(0);
  useEffect(() => {
    if (!run) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setValue(target);
      return;
    }
    const start = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      const progress = Math.min((now - start) / 1100, 1);
      setValue(Math.round(target * (1 - Math.pow(1 - progress, 3))));
      if (progress < 1) frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [target, run]);
  return value;
}

function Counter({ value, label, run }: { value: number; label: string; run: boolean }) {
  const shown = useCountUp(value, run);
  return (
    <li>
      <p className="net-value">{shown.toLocaleString("en-GB")}</p>
      <p>{label}</p>
    </li>
  );
}

/**
 * Boards send order lines through Sourcery to suppliers; delivery data flows back.
 * One line from Shenzhen slips and is rescued by express, which is the event we learn from.
 */
export default function NetworkFlow() {
  const { ref, inView, seen } = useInView<HTMLDivElement>(0.2);
  const data = useSampleData();
  const lines = data?.orders.flatMap((o) => o.lines) ?? [];
  const counters: [number, string][] = [
    [data?.orders.length ?? 0, "orders placed"],
    [lines.length, "order lines routed"],
    [lines.filter((l) => l.delayDays > 0).length, "late lines spotted"],
    [lines.filter((l) => l.rescued).length, "rescued by express"],
  ];

  return (
    <div className="net" ref={ref} data-live={inView} data-seen={seen}>
      <svg viewBox="0 0 1000 440" role="img" aria-label="Order lines flow from customer boards through Sourcery to suppliers, and delivery data flows back.">
        <text className="net-col" x="150" y="22">Boards</text>
        <text className="net-col" x="850" y="22">Suppliers</text>

        {ROWS.map((y, i) => (
          <g key={y}>
            <path className="net-wire" d={inbound(y)} />
            <path className="net-wire" d={outbound(y)} />
            {/* Order lines travel out … */}
            <circle className="net-dot" r="4" style={{ offsetPath: `path("${inbound(y)}")`, animationDelay: `${i * -0.9}s` }} />
            <circle className="net-dot" r="4" style={{ offsetPath: `path("${outbound(y)}")`, animationDelay: `${i * -0.9 - 1.6}s` }} />
            {/* … and what happened to them travels back. */}
            <circle className="net-dot back" r="3" style={{ offsetPath: `path("${outbound(y)}")`, animationDelay: `${i * -1.3 - 0.4}s` }} />
          </g>
        ))}

        {/* The slipped line and its rescue */}
        <circle className="net-dot late" r="4.5" style={{ offsetPath: `path("${outbound(ROWS[0])}")` }} />
        <circle className="net-dot rescue" r="4.5" style={{ offsetPath: `path("${outbound(ROWS[3])}")` }} />

        {BOARDS.map((name, i) => (
          <g key={name} className="net-node" style={{ transitionDelay: `${i * 70}ms` }}>
            <rect x="75" y={ROWS[i] - 24} width="150" height="48" rx="8" />
            <text x="150" y={ROWS[i] + 5}>{name}</text>
          </g>
        ))}

        {SUPPLIERS.map(([name, city], i) => (
          <g key={name} className="net-node" style={{ transitionDelay: `${300 + i * 70}ms` }}>
            <rect x="775" y={ROWS[i] - 24} width="150" height="48" rx="8" />
            <text x="850" y={ROWS[i] - 1}>{name}</text>
            <text className="net-sub" x="850" y={ROWS[i] + 15}>{city}</text>
          </g>
        ))}

        <g className="net-tag late">
          <rect x="640" y="16" width="118" height="24" rx="12" />
          <text x="699" y="32">late · +5 days</text>
        </g>
        <g className="net-tag rescue">
          <rect x="622" y="400" width="136" height="24" rx="12" />
          <text x="690" y="416">rescue · express</text>
        </g>

        <g className="net-hub">
          <circle className="net-pulse" cx={HUB.x} cy={HUB.y} r="48" />
          <circle cx={HUB.x} cy={HUB.y} r="48" />
          <text x={HUB.x} y={HUB.y + 5}>Sourcery</text>
        </g>
      </svg>

      <ul className="net-legend">
        <li><i className="k-order" />Order lines</li>
        <li><i className="k-back" />Delivery data</li>
        <li><i className="k-late" />Late line</li>
        <li><i className="k-rescue" />Rescue order</li>
      </ul>

      <ul className="net-counters">
        {counters.map(([value, label]) => (
          <Counter key={label} value={value} label={label} run={seen && data !== null} />
        ))}
      </ul>
      <p className="net-note">Sample data from the last eight weeks, the same orders the control center shows.</p>
    </div>
  );
}
