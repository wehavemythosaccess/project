"use client";

import Link from "next/link";
import { usePinnedSteps } from "./usePinnedSteps";

const VIEWS = [
  ["Overview", "/dashboard", "Open orders, late lines and margin at a glance."],
  ["Tracking", "/dashboard/tracking", "Every late line, with a rescue order one click away."],
  ["Spending", "/dashboard/spending", "Volume, margin and what rescues cost."],
  ["Suppliers", "/dashboard/suppliers", "On-time share and lead times per supplier."],
] as const;

/** Pinned while scrolling: walks through the real control center pages in a frame. */
export default function ControlPreview() {
  const { track, active, sub, go } = usePinnedSteps(VIEWS.length);
  const [, href] = VIEWS[active];

  return (
    <div className="pin-track" ref={track} style={{ "--steps": VIEWS.length } as React.CSSProperties}>
      <div className="pin">
        <div className="preview-head">
          <div>
            <p className="eyebrow">Visibility</p>
            <h2>Every order, in one view.</h2>
          </div>
          <Link className="pro-btn" href={href}>
            Open the control center
          </Link>
        </div>
        <div className="preview-tabs" role="tablist" aria-label="Control center pages">
          {VIEWS.map(([name, , text], i) => (
            <button
              key={name}
              role="tab"
              aria-selected={i === active}
              className={i === active ? "on" : undefined}
              style={i === active ? ({ "--sub": sub } as React.CSSProperties) : undefined}
              onClick={() => go(i)}
            >
              <strong>{name}</strong>
              <span>{text}</span>
            </button>
          ))}
        </div>
        <div className="frame">
          <iframe src={href} title="Control center preview" loading="lazy" tabIndex={-1} />
          <span className="frame-note">Live preview · sample data</span>
        </div>
      </div>
    </div>
  );
}
