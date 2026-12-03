"use client";

import { useUser } from "@clerk/nextjs";
import { useEffect, useState } from "react";

const NAV = [
  ["How it works", "#how"],
  ["Demo", "#demo"],
  ["For suppliers", "#suppliers"],
  ["Why Sourcery", "#why"],
  ["Control center", "/dashboard"],
  ["About", "/about"],
] as const;

/**
 * Transparent over the hero, then a solid light bar once the light page has slid in.
 * On a page without the hero (`standalone`) the bar is solid from the start and the
 * section links lead back to the landing page.
 */
export default function SiteHeader({ standalone = false }: { standalone?: boolean }) {
  const [scrolled, setSolid] = useState(false);
  const solid = standalone || scrolled;
  const to = (href: string) => (standalone && href.startsWith("#") ? `/${href}` : href);
  const { isSignedIn, user } = useUser();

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
      <a href={isSignedIn ? "/account" : "/sign-in"} className="site-account">
        {isSignedIn ? "My orders" : "Sign in"}
      </a>
      <a href="/dashboard" className="site-dashboard">
        {isSignedIn ? (
          // eslint-disable-next-line @next/next/no-img-element -- Clerk-hosted avatar, tiny
          <img src={user.imageUrl} alt="" width={26} height={26} />
        ) : (
          <svg viewBox="0 0 24 24" width={26} height={26} aria-hidden="true">
            <circle cx="12" cy="12" r="12" fill="currentColor" opacity="0.2" />
            <circle cx="12" cy="9.5" r="4" fill="currentColor" />
            <path d="M4.5 19.5a8.5 8.5 0 0 1 15 0" fill="currentColor" />
          </svg>
        )}
        Dashboard
      </a>
      <a href={to("#demo")} className="site-cta">
        Try the demo
      </a>
    </header>
  );
}
