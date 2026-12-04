"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { Profile } from "@/lib/account";
import type { OrderJson, RunSummary } from "@/lib/sourcer/server";

// Building blocks of the customer workspace. The classes come from app/dashboard/dashboard.css
// (read-only) and app/dashboard/workspace.css. Only types are imported from the server modules.

export function PageHead({ title, note, children }: { title: string; note?: string; children?: React.ReactNode }) {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {note && <p className="muted">{note}</p>}
      </div>
      {children}
    </header>
  );
}

export function Card({
  title,
  note,
  action,
  children,
}: {
  title?: string;
  note?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="card">
      {(title || action) && (
        <div className="card-head">
          <div>
            {title && <h2>{title}</h2>}
            {note && <p className="muted small">{note}</p>}
          </div>
          {action}
        </div>
      )}
      <div className="card-body">{children}</div>
    </section>
  );
}

/** Marker kinds of dashboard.css: a shape plus a label, so a status never depends on colour alone. */
export type TagKind = "on" | "off" | "on_track" | "fix" | "opportunity" | "rescued";

export function Tag({ kind, children }: { kind: TagKind; children: React.ReactNode }) {
  return <span className={`tag ${kind}`}>{children}</span>;
}

/** An empty list: what is missing and the next step. */
export function Empty({ text, cta = "Start a new order", href = "/dashboard/order" }: { text: string; cta?: string | null; href?: string }) {
  return (
    <div className="account-empty">
      <p className="muted">{text}</p>
      {cta && (
        <Link className="btn" href={href}>
          {cta}
        </Link>
      )}
    </div>
  );
}

// ---- orders ------------------------------------------------------------------------------

export type OrderStatus = "placed" | "priced" | "paid" | "ordering" | "ordered" | "failed" | "cancelled";

const ORDER_STATUS: Record<OrderStatus, [TagKind, string]> = {
  placed: ["off", "Awaiting payment"],
  priced: ["off", "Priced, awaiting payment"],
  paid: ["opportunity", "Paid"],
  ordering: ["on_track", "Ordering"],
  ordered: ["on", "Ordered"],
  failed: ["fix", "Failed"],
  cancelled: ["off", "Cancelled"],
};

export function OrderTag({ status }: { status: string }) {
  const [kind, label] = ORDER_STATUS[status as OrderStatus] ?? ["off", status];
  return <Tag kind={kind}>{label}</Tag>;
}

/** Orders the customer can still pay or cancel. */
export const payable = (o: OrderJson) => o.status === "placed" || o.status === "priced";

/** What the customer pays: the checkout amount once there is one, the priced total before. */
export const orderTotalCents = (o: OrderJson) => (o.charged_cents > 0 ? o.charged_cents : o.total_cents);

const LINE_STATUS: Record<string, [TagKind, string]> = {
  pending: ["off", "Pending"],
  ordered: ["on_track", "Ordered"],
  delivered: ["on", "Delivered"],
  skipped: ["off", "Skipped"],
  failed: ["fix", "Failed"],
};

export function LineTag({ status }: { status: string }) {
  const [kind, label] = LINE_STATUS[status] ?? ["off", status];
  return <Tag kind={kind}>{label}</Tag>;
}

// ---- runs --------------------------------------------------------------------------------

export function RunTag({ run }: { run: RunSummary }) {
  const s = run.status;
  if (s === "complete") return <Tag kind="on">Complete</Tag>;
  if (s === "partial") return <Tag kind="rescued">Partial</Tag>;
  if (s === "failed") return <Tag kind="fix">Failed</Tag>;
  if (s === "cancelled") return <Tag kind="off">Cancelled</Tag>;
  if (s === "queued" || s === "pending") return <Tag kind="off">Queued</Tag>;
  return <Tag kind="on_track">{s === "running" ? "Sourcing" : s}</Tag>;
}

// ---- profile -----------------------------------------------------------------------------

/** The same rule as canShip in lib/account.ts, which is server-only. */
export const canShip = (p: Profile) => Boolean(p.address1 && p.postalCode && p.city && p.country && (p.company || p.contact));

// ---- data --------------------------------------------------------------------------------

export type Loaded<T> =
  | { state: "loading" }
  | { state: "error"; status: number; message: string }
  | { state: "ok"; data: T };

/** Message for a failed API call, by status. */
export function problem(status: number, body: { error?: string } | null): string {
  if (status === 401) return "Your session has ended. Sign in again.";
  if (status === 503) return body?.error ?? "This part of Sourcery is not configured on this deployment.";
  return body?.error ?? "The server could not answer. Try again in a moment.";
}

/** GET a JSON API route of the signed-in customer. */
export function useApi<T>(url: string): [Loaded<T>, () => void] {
  const [loaded, setLoaded] = useState<Loaded<T>>({ state: "loading" });
  const load = useCallback(() => {
    fetch(url, { cache: "no-store" })
      .then(async (r) => {
        const body = await r.json().catch(() => null);
        setLoaded(r.ok ? { state: "ok", data: body as T } : { state: "error", status: r.status, message: problem(r.status, body) });
      })
      .catch(() => setLoaded({ state: "error", status: 0, message: "The server could not be reached." }));
  }, [url]);
  useEffect(load, [load]);
  return [loaded, load];
}

/** Loading text or the error of a section; null once the data is there. */
export function Pending({ loaded }: { loaded: Loaded<unknown> }) {
  if (loaded.state === "loading") return <p className="muted">Loading…</p>;
  if (loaded.state === "error") return <p className="muted">{loaded.message}</p>;
  return null;
}

/** POST/PATCH/DELETE JSON; answers the status and the parsed body. */
export async function send<T = Record<string, unknown>>(
  url: string,
  method: "POST" | "PATCH" | "DELETE",
  body: unknown,
): Promise<{ ok: boolean; status: number; body: (T & { error?: string }) | null }> {
  try {
    const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { ok: r.ok, status: r.status, body: await r.json().catch(() => null) };
  } catch {
    return { ok: false, status: 0, body: { error: "The server could not be reached." } as T & { error?: string } };
  }
}

/** ISO time as epoch ms; 0 for a missing or unreadable value. */
export const ms = (iso: string | null | undefined) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : 0;
};
