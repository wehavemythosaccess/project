"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { PROMO } from "@/lib/credits";
import "./arctic-promo.css";

// The Arctic Express offer banner: 50% off credits (every checkout books twice the credits, lib/credits.ts
// creditsFor) with a countdown to PROMO.endsAt. Renders only in the browser, so a cached page never shows an
// expired offer, and disappears when the countdown ends. `logo` adds the hackathon logo above the copy.

const pad = (n: number) => String(n).padStart(2, "0");

function left(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return { d: Math.floor(s / 86400), h: Math.floor((s % 86400) / 3600), m: Math.floor((s % 3600) / 60), s: s % 60 };
}

export default function ArcticPromo({ cta, logo }: { cta?: { href: string; label: string }; logo?: boolean }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  if (now === null || now >= PROMO.endsAt) return null;
  const t = left(PROMO.endsAt - now);
  const units = [
    ...(t.d > 0 ? [[t.d, "d"] as const] : []),
    [t.h, "h"] as const,
    [t.m, "m"] as const,
    [t.s, "s"] as const,
  ];

  return (
    <aside className="arctic" aria-label={`${PROMO.name} offer`}>
      <div className="arctic-snow" aria-hidden />
      <div className="arctic-copy">
        {logo && (
          // eslint-disable-next-line @next/next/no-img-element -- small static logo, as on the landing hero
          <img className="arctic-logo" src="/arctic-express-hero.png" alt="Arctic Express Hackathon" width={1085} height={362} />
        )}
        <p className="arctic-eyebrow">{PROMO.name} offer</p>
        <p className="arctic-title">
          <strong>{PROMO.offPct}% off</strong> every credit pack
        </p>
        <p className="arctic-sub">Every checkout books {PROMO.multiplier}× the credits, on top of the volume bonus.</p>
      </div>
      <div className="arctic-clock" role="timer" aria-label="Time left">
        <span className="arctic-ends">Ends in</span>
        <span className="arctic-digits">
          {units.map(([v, u]) => (
            <span key={u} className="arctic-unit">
              <b>{u === "d" ? v : pad(v)}</b>
              <i>{u}</i>
            </span>
          ))}
        </span>
      </div>
      {cta && (
        <Link className="arctic-cta" href={cta.href}>
          {cta.label}
        </Link>
      )}
    </aside>
  );
}
