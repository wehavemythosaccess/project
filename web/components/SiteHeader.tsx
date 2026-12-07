"use client";

import { useEffect, useState } from "react";

const NAV = [
  ["How it works", "#how"],
  ["Demo", "#demo"],
  ["Why Sourcery", "#why"],
  ["About", "/about"],
] as const;

/**
 * Transparent over the hero, then a solid light bar once the light page has slid in.
 * On a page without the hero (`standalone`) the bar is solid from the start and the
 * section links lead back to the landing page.
 */
export default function SiteHeader({ standalone = false }: { standalone?: boolean }) {
  const [scrolled, setSolid] = useState(false);
  // Phones: the links live in a menu under the bar, opened with the menu button.
  const [open, setOpen] = useState(false);
  const solid = standalone || scrolled || open;
  const to = (href: string) => (standalone && href.startsWith("#") ? `/${href}` : href);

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

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <header className={`site-header${solid ? " solid" : ""}${open ? " open" : ""}`}>
      <a href={standalone ? "/" : "#intro"} className="site-brand">
        Sourcery
      </a>
      <nav>
        {NAV.map(([text, href]) => (
          <a key={href} href={to(href)}>
            {text}
          </a>
        ))}
      </nav>
      <a href={to("#demo")} className="site-cta" onClick={() => setOpen(false)}>
        See the demo
      </a>
      <button
        type="button"
        className="site-menu-btn"
        aria-label={open ? "Close menu" : "Open menu"}
        aria-expanded={open}
        aria-controls="site-menu"
        onClick={() => setOpen((value) => !value)}
      >
        <svg viewBox="0 0 24 24" width={24} height={24} aria-hidden="true">
          {open ? (
            <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" />
          ) : (
            <path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" />
          )}
        </svg>
      </button>
      <div id="site-menu" className="site-menu" hidden={!open}>
        {NAV.map(([text, href]) => (
          <a key={href} href={to(href)} onClick={() => setOpen(false)}>
            {text}
          </a>
        ))}
      </div>
    </header>
  );
}
