"use client";

import { UserButton } from "@clerk/nextjs";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import BuyCredits, { CREDITS_CHANGED } from "@/app/dashboard/credits/BuyCredits";
import { LINE_COST } from "@/lib/credits";
import { NEW_ORDER_EVENT } from "@/lib/session";

// Frame of the signed-in customer's workspace (/dashboard/*): top bar, side menu and the page.
// Everything in it is the customer's own data; the team pages live under /admin.
// Without run credits the workspace shows the credits offer instead of the page, except on the pages
// a customer needs anyway: credits, account, orders, agent sign-in and paying for a finished run
// (/dashboard/order?run=). The team (isAdmin) is never gated. The sourcing backend charges every run
// itself, so this gate is the front door, not the lock.

const ICON = {
  overview: "M2 7l6-5 6 5v7H2z",
  order: "M8 3v10M3 8h10",
  schematic: "M1 8h2.5l1.25-3 2.5 6 2.5-6 2.5 6 1.25-3H15",
  components: "M5 3.5h6v9H5zM5 6H2.5M5 10H2.5M11 6h2.5M11 10h2.5",
  orders: "M2 4.5l6-3 6 3v7l-6 3-6-3zM2 4.5l6 3 6-3M8 7.5v7",
  account: "M8 7.5a3 3 0 100-6 3 3 0 000 6zM2.5 14.5c0-3 2.5-5 5.5-5s5.5 2 5.5 5",
  agents: "M4 4.5h8a1.5 1.5 0 011.5 1.5v5A1.5 1.5 0 0112 12.5H4A1.5 1.5 0 012.5 11V6A1.5 1.5 0 014 4.5zM8 4.5V2M6 8.5h.01M10 8.5h.01M1 8v2M15 8v2",
  plug: "M5.5 1.5v3M10.5 1.5v3M3.5 4.5h9v3a4.5 4.5 0 01-9 0zM8 12v2.5",
  admin: "M8 1.5l5.5 2v4c0 3.5-2.4 6-5.5 7-3.1-1-5.5-3.5-5.5-7v-4z",
  credits: "M8 14.5a6.5 6.5 0 100-13 6.5 6.5 0 000 13zM10 5.8C9.5 5.3 8.8 5 8 5c-1.4 0-2.2.7-2.2 1.6 0 2 4.4 1 4.4 3 0 .9-.9 1.6-2.2 1.6-.9 0-1.7-.4-2.2-1M8 3.8V5M8 11.2v1",
} as const;

type IconName = keyof typeof ICON;
type Item = readonly [label: string, href: string, icon: IconName];

const GROUPS: { title: string; items: Item[]; admin?: boolean }[] = [
  {
    title: "Workspace",
    items: [
      ["Overview", "/dashboard", "overview"],
      ["New order", "/dashboard/order", "order"],
      ["Schematic", "/dashboard/schematic", "schematic"],
      ["Orders", "/dashboard/orders", "orders"],
      ["Components", "/dashboard/components", "components"],
    ],
  },
  {
    title: "Account",
    items: [
      ["Credits", "/dashboard/credits", "credits"],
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

const UNGATED = ["/dashboard/credits", "/dashboard/account", "/dashboard/orders", "/dashboard/runs", "/dashboard/agents/authorize"];

/** The customer's run credits, read again on every page change and when a page says they changed. */
function useCredits(initial: number | null): number | null {
  const path = usePathname();
  const [credits, setCredits] = useState(initial);
  useEffect(() => {
    let live = true;
    const load = () =>
      fetch("/api/account/credits", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((c) => {
          if (live && c && typeof c.balance === "number") setCredits(c.balance);
        })
        .catch(() => undefined);
    load();
    window.addEventListener(CREDITS_CHANGED, load);
    return () => {
      live = false;
      window.removeEventListener(CREDITS_CHANGED, load);
    };
  }, [path]);
  return credits;
}

function Paywall() {
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Buy credits to use your workspace</h1>
          <p className="muted">
            A sourcing run costs {LINE_COST} credits per component. Your account, orders and receipts stay open without credits.
          </p>
        </div>
      </header>
      <BuyCredits title="Credits" />
    </>
  );
}

export default function UserShell({ isAdmin, credits: initialCredits, children }: { isAdmin: boolean; credits: number | null; children: React.ReactNode }) {
  const path = usePathname();
  const query = useSearchParams();
  const credits = useCredits(initialCredits);
  // null: the backend could not say; the page stays open and the backend decides when a run starts.
  const gated =
    !isAdmin &&
    credits !== null &&
    credits < LINE_COST &&
    !UNGATED.some((p) => path === p || path.startsWith(`${p}/`)) &&
    !(path === "/dashboard/order" && query.get("run"));
  // Sub-pages (/dashboard/orders/<id>, /dashboard/agents/authorize) belong to their parent item;
  // a run's page (/dashboard/runs/<id>) is listed under Orders.
  const matches = (href: string) =>
    href === path ||
    (href !== "/dashboard" && path.startsWith(`${href}/`)) ||
    (href === "/dashboard/orders" && path.startsWith("/dashboard/runs/"));
  // On the order page already, "New order" does not remount it: the page clears its board.
  const newOrder = () => {
    if (path === "/dashboard/order") window.dispatchEvent(new Event(NEW_ORDER_EVENT));
  };
  // The order flow needs the whole width for the board and the offer tables.
  const wide = path === "/dashboard/order" || path.startsWith("/dashboard/runs/");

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
          <Link className="btn" href="/dashboard/order" onClick={newOrder}>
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
                <Link
                  key={href}
                  href={href}
                  aria-current={matches(href) ? "page" : undefined}
                  onClick={href === "/dashboard/order" ? newOrder : undefined}
                >
                  <Icon name={icon} />
                  {label}
                  {href === "/dashboard/credits" && credits !== null && <span className="badge">{credits}</span>}
                </Link>
              ))}
            </div>
          ))}
        </nav>
      </aside>
      <main className={`content${wide ? " ws-wide" : ""}`}>
        <div className="page">{gated ? <Paywall /> : children}</div>
      </main>
    </div>
  );
}
