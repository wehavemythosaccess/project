"use client";

import { UserButton } from "@clerk/nextjs";
import Link from "next/link";
import { usePathname } from "next/navigation";

// Frame of the signed-in customer's workspace (/dashboard/*): top bar, side menu and the page.
// Everything in it is the customer's own data; the team pages live under /admin.

const ICON = {
  overview: "M2 7l6-5 6 5v7H2z",
  order: "M8 3v10M3 8h10",
  orders: "M2 4.5l6-3 6 3v7l-6 3-6-3zM2 4.5l6 3 6-3M8 7.5v7",
  account: "M8 7.5a3 3 0 100-6 3 3 0 000 6zM2.5 14.5c0-3 2.5-5 5.5-5s5.5 2 5.5 5",
  agents: "M4 4.5h8a1.5 1.5 0 011.5 1.5v5A1.5 1.5 0 0112 12.5H4A1.5 1.5 0 012.5 11V6A1.5 1.5 0 014 4.5zM8 4.5V2M6 8.5h.01M10 8.5h.01M1 8v2M15 8v2",
  plug: "M5.5 1.5v3M10.5 1.5v3M3.5 4.5h9v3a4.5 4.5 0 01-9 0zM8 12v2.5",
  admin: "M8 1.5l5.5 2v4c0 3.5-2.4 6-5.5 7-3.1-1-5.5-3.5-5.5-7v-4z",
} as const;

type IconName = keyof typeof ICON;
type Item = readonly [label: string, href: string, icon: IconName];

const GROUPS: { title: string; items: Item[]; admin?: boolean }[] = [
  {
    title: "Workspace",
    items: [
      ["Overview", "/dashboard", "overview"],
      ["New order", "/dashboard/order", "order"],
      ["Orders", "/dashboard/orders", "orders"],
    ],
  },
  {
    title: "Account",
    items: [
      ["Account & billing", "/dashboard/account", "account"],
      ["Agents", "/dashboard/agents", "agents"],
      ["MCP setup", "/dashboard/mcp", "plug"],
    ],
  },
  { title: "Team", items: [["Admin", "/admin", "admin"]], admin: true },
];

function Icon({ name }: { name: IconName }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" strokeLinecap="round" aria-hidden>
      <path d={ICON[name]} />
    </svg>
  );
}

export default function UserShell({ isAdmin, children }: { isAdmin: boolean; children: React.ReactNode }) {
  const path = usePathname();
  // Sub-pages (/dashboard/orders/<id>, /dashboard/agents/authorize) belong to their parent item.
  const matches = (href: string) => href === path || (href !== "/dashboard" && path.startsWith(`${href}/`));
  // The order flow needs the whole width for the board and the offer tables.
  const wide = path === "/dashboard/order";

  return (
    <div className="app ws">
      <header className="top">
        <Link href="/" className="top-brand" title="Back to the site">
          <span className="mark" aria-hidden>
            S
          </span>
          Sourcery
        </Link>
        <div className="ws-top-actions">
          <Link className="btn" href="/dashboard/order">
            New order
          </Link>
          <UserButton />
        </div>
      </header>
      <aside className="side">
        <nav aria-label="Workspace">
          {GROUPS.filter((g) => !g.admin || isAdmin).map((g) => (
            <div key={g.title} className="side-group">
              <p className="side-title">{g.title}</p>
              {g.items.map(([label, href, icon]) => (
                <Link key={href} href={href} aria-current={matches(href) ? "page" : undefined}>
                  <Icon name={icon} />
                  {label}
                </Link>
              ))}
            </div>
          ))}
        </nav>
      </aside>
      <main className={`content${wide ? " ws-wide" : ""}`}>
        <div className="page">{children}</div>
      </main>
    </div>
  );
}
