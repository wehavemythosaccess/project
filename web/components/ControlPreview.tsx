"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { usePinnedSteps } from "./usePinnedSteps";

const VIEWS = [
  ["Overview", "/dashboard", "Open orders, late lines and margin at a glance."],
  ["Tracking", "/dashboard/tracking", "Every late line, with a rescue order one click away."],
  ["Spending", "/dashboard/spending", "Volume, margin and what rescues cost."],
  ["Suppliers", "/dashboard/suppliers", "On-time share and lead times per supplier."],
  ["Advice", "/dashboard/insights", "What we tell each supplier to change."],
] as const;

/** Pinned while scrolling: walks through the real control center pages in a frame. */
export default function ControlPreview() {
  const { track, active, go } = usePinnedSteps(VIEWS.length);
  const frame = useRef<HTMLIFrameElement>(null);
  const [near, setNear] = useState(false);
  const [, href] = VIEWS[active];

  // Load the control center only when the section is about to come into view.
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setNear(true);
          observer.disconnect();
        }
      },
      { rootMargin: "800px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [track]);

  // Switch pages by clicking the menu inside the frame: an in-app navigation, not a reload.
  useEffect(() => {
    const doc = frame.current?.contentDocument;
    if (!doc || doc.location.pathname === href) return;
    const link = doc.querySelector<HTMLAnchorElement>(`.side a[href="${href}"]`);
    if (link) link.click();
    else if (frame.current) frame.current.src = href;
  }, [href]);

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
            <button key={name} role="tab" aria-selected={i === active} className={i === active ? "on" : undefined} onClick={() => go(i)}>
              <strong>{name}</strong>
              <span>{text}</span>
            </button>
          ))}
        </div>
        <div className="frame">
          {near && <iframe ref={frame} src="/dashboard" title="Control center preview" tabIndex={-1} />}
          <span className="frame-note">Live preview · sample data</span>
        </div>
      </div>
    </div>
  );
}
