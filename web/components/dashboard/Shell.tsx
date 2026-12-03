"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { DashboardProvider, useDashboard } from "./store";

// Icon paths on a 16px grid, stroked.
const ICON = {
  overview: "M2 7l6-5 6 5v7H2z",
  orders: "M2 4.5l6-3 6 3v7l-6 3-6-3zM2 4.5l6 3 6-3M8 7.5v7",
  tracking: "M1.5 4h8v7h-8zM9.5 6.5h3l2 2.5v2h-5M4 13a1.3 1.3 0 100-2.6A1.3 1.3 0 004 13zM11.5 13a1.3 1.3 0 100-2.6 1.3 1.3 0 000 2.6z",
  spending: "M2 14V8M6.5 14V2M11 14V6M14 14H1",
  suppliers: "M2 14V6l4 2V6l4 2V3h4v11z",
  insights: "M8 1.5a4.5 4.5 0 00-2.5 8.2V12h5V9.7A4.5 4.5 0 008 1.5zM6 14.5h4",
  system: "M8 10.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM8 1v2M8 13v2M1 8h2M13 8h2M3 3l1.5 1.5M11.5 11.5L13 13M13 3l-1.5 1.5M4.5 11.5L3 13",
} as const;

type IconName = keyof typeof ICON;

const GROUPS: { title: string; items: [string, string, IconName][] }[] = [
  {
    title: "Workspace",
    items: [
      ["Overview", "/dashboard", "overview"],
      ["Orders", "/dashboard/orders", "orders"],
      ["Tracking", "/dashboard/tracking", "tracking"],
    ],
  },
  {
    title: "Insights",
    items: [
      ["Spending", "/dashboard/spending", "spending"],
      ["Suppliers", "/dashboard/suppliers", "suppliers"],
      ["Advice", "/dashboard/insights", "insights"],
    ],
  },
];

function Icon({ name }: { name: IconName }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" strokeLinecap="round" aria-hidden>
      <path d={ICON[name]} />
    </svg>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const { now, orders, late, advice } = useDashboard();
  const badge: Record<string, number> = {
    "/dashboard/orders": orders.length,
    "/dashboard/tracking": late.length,
    "/dashboard/insights": advice.length,
  };
  const all = [...GROUPS.flatMap((g) => g.items), ["System", "/dashboard/system", "system"] as const];
  const current = all.find(([, href]) => href === path)?.[0] ?? "Overview";

  const item = ([label, href, icon]: readonly [string, string, IconName]) => (
    <Link key={href} href={href} aria-current={path === href ? "page" : undefined}>
      <Icon name={icon} />
      {label}
      {badge[href] > 0 && <span className="badge">{badge[href]}</span>}
    </Link>
  );

  return (
    <div className="app">
      <header className="top">
        <Link href="/" className="top-brand">
          Sourcery
        </Link>
        <span className="crumb">
          Control center <span aria-hidden>/</span> <strong>{current}</strong>
        </span>
        <span className="tag off top-note">Sample data · no login yet</span>
        <Link className="btn" href="/#demo">
          New order
        </Link>
      </header>
      <aside className="side">
        <nav aria-label="Control center">
          {GROUPS.map((group) => (
            <div key={group.title} className="side-group">
              <p className="side-title">{group.title}</p>
              {group.items.map(item)}
            </div>
          ))}
        </nav>
        <nav className="side-foot" aria-label="System">
          {item(["System", "/dashboard/system", "system"])}
          <Link href="/">Back to site</Link>
        </nav>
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
