"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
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
  customers: "M6 7.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM1.5 14c0-2.5 2-4 4.5-4s4.5 1.5 4.5 4M11 7.3a2.3 2.3 0 100-4.6M12 10.2c1.5.4 2.5 1.7 2.5 3.8",
  agents: "M4 4.5h8a1.5 1.5 0 011.5 1.5v5A1.5 1.5 0 0112 12.5H4A1.5 1.5 0 012.5 11V6A1.5 1.5 0 014 4.5zM8 4.5V2M6 8.5h.01M10 8.5h.01M1 8v2M15 8v2",
  plug: "M5.5 1.5v3M10.5 1.5v3M3.5 4.5h9v3a4.5 4.5 0 01-9 0zM8 12v2.5",
  search: "M7 12A5 5 0 107 2a5 5 0 000 10zM11 11l3.5 3.5",
} as const;

type IconName = keyof typeof ICON;
type Item = readonly [label: string, href: string, icon: IconName];

const GROUPS: { title: string; items: Item[] }[] = [
  {
    title: "Workspace",
    items: [
      ["Overview", "/dashboard", "overview"],
      ["New order", "/dashboard/order", "orders"],
      ["Orders", "/dashboard/orders", "orders"],
      ["Tracking", "/dashboard/tracking", "tracking"],
      ["Customers", "/dashboard/customers", "customers"],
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
  {
    title: "Admin",
    items: [
      ["System", "/dashboard/system", "system"],
      ["Agents", "/dashboard/agents", "agents"],
      ["MCP setup", "/dashboard/mcp", "plug"],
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
  const router = useRouter();
  const search = useRef<HTMLInputElement>(null);
  const { now, orders, late, advice, query, setQuery } = useDashboard();
  const badge: Record<string, number> = {
    "/dashboard/orders": orders.length,
    "/dashboard/tracking": late.length,
    "/dashboard/insights": advice.length,
  };
  // Sub-pages (e.g. /dashboard/agents/authorize) belong to their parent item.
  const matches = (href: string) => href === path || (href !== "/dashboard" && path.startsWith(`${href}/`));
  const group = GROUPS.find((g) => g.items.some(([, href]) => matches(href))) ?? GROUPS[0];
  const current = group.items.find(([, href]) => matches(href))?.[0] ?? "Overview";

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        search.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="app">
      <header className="top">
        <Link href="/" className="top-brand" title="Back to the site">
          <span className="mark" aria-hidden>
            S
          </span>
          Sourcery
        </Link>
        <label className="search">
          <Icon name="search" />
          <input
            ref={search}
            type="search"
            placeholder="Search orders, customers, parts, suppliers"
            aria-label="Search orders"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (path !== "/dashboard/orders") router.push("/dashboard/orders");
            }}
          />
          <kbd>⌘K</kbd>
        </label>
        <span className="tag off top-note">Sample data · no login yet</span>
        <Link className="btn" href="/dashboard/order">
          New order
        </Link>
      </header>
      <aside className="side">
        <nav aria-label="Control center">
          {GROUPS.map((g) => (
            <div key={g.title} className="side-group">
              <p className="side-title">{g.title}</p>
              {g.items.map(([label, href, icon]) => (
                <Link key={href} href={href} aria-current={matches(href) ? "page" : undefined}>
                  <Icon name={icon} />
                  {label}
                  {badge[href] > 0 && <span className="badge">{badge[href]}</span>}
                </Link>
              ))}
            </div>
          ))}
        </nav>
      </aside>
      <main className="content">
        <p className="crumb">
          <span>
            {group.title} <span aria-hidden>/</span> {current}
          </span>
          {now > 0 && (
            <span className="asof">
              As of{" "}
              {new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(now)}
            </span>
          )}
        </p>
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
