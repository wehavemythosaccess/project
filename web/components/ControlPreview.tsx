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

const FADE_MS = 170;
const FADE_ID = "preview-fade";
// Injected into the preview frame, so the dashboard's own styles stay untouched.
const FADE_CSS = `
  .app .content { transition: opacity ${FADE_MS}ms ease, transform 260ms cubic-bezier(0.16, 1, 0.3, 1); }
  html[data-switching] .app .content { opacity: 0; transform: translateY(10px); }
  .side a { transition: background-color 200ms ease, color 200ms ease; }
`;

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
  // The page content fades out first and back in once the new page is there, so the
  // app's top bar and menu stay put and only the content changes.
  useEffect(() => {
    const iframe = frame.current;
    const doc = iframe?.contentDocument;
    if (!iframe || !doc?.documentElement) return;
    const root = doc.documentElement;
    const at = () => iframe.contentDocument?.location.pathname;
    if (at() === href) {
      delete root.dataset.switching;
      return;
    }

    const navigate = () => {
      const link = doc.querySelector<HTMLAnchorElement>(`.side a[href="${href}"]`);
      if (link) link.click();
      else iframe.src = href;
    };
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      navigate();
      return;
    }

    if (!doc.getElementById(FADE_ID)) {
      const style = doc.createElement("style");
      style.id = FADE_ID;
      style.textContent = FADE_CSS;
      doc.head.appendChild(style);
    }
    root.dataset.switching = "";

    let poll = 0;
    let giveUp = 0;
    const reveal = () => {
      window.clearInterval(poll);
      window.clearTimeout(giveUp);
      // After a full reload the document is new and carries no fade state.
      const now = iframe.contentDocument?.documentElement;
      if (now) delete now.dataset.switching;
    };
    const out = window.setTimeout(() => {
      navigate();
      poll = window.setInterval(() => {
        if (at() === href) reveal();
      }, 30);
      giveUp = window.setTimeout(reveal, 1500);
    }, FADE_MS);

    // A newer step took over while this one was still fading: it keeps the content hidden.
    return () => {
      window.clearTimeout(out);
      window.clearInterval(poll);
      window.clearTimeout(giveUp);
    };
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
