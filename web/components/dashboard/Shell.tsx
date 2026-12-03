"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { DashboardProvider, useDashboard } from "./store";

const MENU = [
  ["Overview", "/dashboard"],
  ["Orders", "/dashboard/orders"],
  ["Tracking", "/dashboard/tracking"],
  ["Spending", "/dashboard/spending"],
  ["Suppliers", "/dashboard/suppliers"],
  ["Insights", "/dashboard/insights"],
  ["System", "/dashboard/system"],
] as const;

function Frame({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const { now, late, advice } = useDashboard();
  const badge: Record<string, number> = {
    "/dashboard/tracking": late.length,
    "/dashboard/insights": advice.length,
  };
  return (
    <div className="app">
      <aside className="side">
        <Link href="/" className="side-brand">
          Mnemos
          <span>Operations</span>
        </Link>
        <nav aria-label="Dashboard">
          {MENU.map(([label, href]) => (
            <Link key={href} href={href} aria-current={path === href ? "page" : undefined}>
              {label}
              {badge[href] > 0 && <span className="badge">{badge[href]}</span>}
            </Link>
          ))}
        </nav>
        <div className="side-foot">
          <p>Sample data. No login yet.</p>
          <Link href="/#demo">Place a demo order</Link>
          <Link href="/">Back to site</Link>
        </div>
      </aside>
      <main className="content">
        {!now && <p className="muted">Loading…</p>}
        {/* Always rendered so Next can validate and prefetch the page; hidden until data is loaded. */}
        <div className="page" hidden={!now}>
          {children}
        </div>
      </main>
    </div>
  );
}

export default function Shell({ children }: { children: React.ReactNode }) {
  return (
    <DashboardProvider>
      <Frame>{children}</Frame>
    </DashboardProvider>
  );
}
