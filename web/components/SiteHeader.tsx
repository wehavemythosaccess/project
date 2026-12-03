"use client";

import { useUser } from "@clerk/nextjs";
import { useEffect, useState } from "react";

const NAV = [
  ["How it works", "#how"],
  ["Demo", "#demo"],
  ["For suppliers", "#suppliers"],
  ["Why Sourcery", "#why"],
  ["Control center", "/dashboard"],
] as const;

/** Transparent over the hero, then a solid light bar once the light page has slid in. */
export default function SiteHeader() {
  const [solid, setSolid] = useState(false);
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
      <a href={isSignedIn ? "/account" : "/sign-in"} className="site-account">
        {isSignedIn ? "My orders" : "Sign in"}
      </a>
      {isSignedIn && (
        <a href="/dashboard" className="site-dashboard">
          {/* eslint-disable-next-line @next/next/no-img-element -- Clerk-hosted avatar, tiny */}
          <img src={user.imageUrl} alt="" width={24} height={24} />
          Dashboard
        </a>
      )}
      <a href="#demo" className="site-cta">
        Try the demo
      </a>
    </header>
  );
}
