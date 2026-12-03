"use client";

import { useEffect, useState } from "react";

const NAV = [
  ["How it works", "#how"],
  ["Demo", "#demo"],
  ["Why Sourcery", "#why"],
  ["Control center", "/dashboard"],
] as const;

/** Transparent over the hero, then a solid light bar once the light page has slid in. */
export default function SiteHeader() {
  const [solid, setSolid] = useState(false);

  useEffect(() => {
    const onScroll = () => setSolid(window.scrollY > window.innerHeight - 72);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  return (
    <header className={`site-header${solid ? " solid" : ""}`}>
      <a href="#intro" className="site-brand">
        Sourcery
      </a>
      <nav>
        {NAV.map(([text, href]) => (
          <a key={href} href={href}>
            {text}
          </a>
        ))}
      </nav>
      <a href="#demo" className="site-cta">
        Try the demo
      </a>
    </header>
  );
}
