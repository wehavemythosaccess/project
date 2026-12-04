"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import {
  DEFAULT_SETTINGS,
  WEEKS,
  counts,
  economics,
  fromOrderJson,
  lateLines,
  supplierStats,
  type Economics,
  type LateLine,
  type Order,
  type Settings,
  type SupplierStats,
} from "@/lib/orders";
import { supplierAdvice, type Recommendation } from "@/lib/report";
import { sampleOrders } from "@/lib/sample";
import type { OpsJson, OrderJson } from "@/lib/sourcer/server";

// The data behind every control center page, from one of two sources:
//   "admin"    real orders and rules from /api/admin/orders and /api/admin/ops; actions POST to /api/admin/ops,
//   "example"  the fictional orders of lib/sample.ts with default rules; actions change memory only.
// Nothing is kept in the browser.

export type Source = "admin" | "example";

export interface CustomerName {
  name: string;
  email: string;
}

interface Store {
  source: Source;
  /** Path the pages live under: "/admin" or "/example". */
  base: string;
  /** Which orders the stats cover, for page notes. */
  basis: string;
  /** Epoch ms the data was loaded at; 0 while loading. */
  now: number;
  /** Set when loading failed; the pages then show nothing rather than stale or made-up data. */
  error: string;
  /** The result of the last action that failed, shown above the page. */
  notice: string;
  /** Every order, newest first. */
  orders: Order[];
  /** The orders the stats count: paid or later. */
  counted: Order[];
  /** Admin: names of the customers by account id. */
  customers: Record<string, CustomerName>;
  settings: Settings;
  stats: SupplierStats[];
  advice: Recommendation[];
  late: LateLine[];
  money: Economics;
  rescue: (keys: string[]) => Promise<void>;
  updateSettings: (settings: Settings) => Promise<void>;
  reload: () => Promise<void>;
  /** Text typed into the search box in the top bar. */
  query: string;
  setQuery: (query: string) => void;
}

const Context = createContext<Store | null>(null);

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error ?? `The server answered ${res.status}.`);
  return data as T;
}

const settingsOf = (ops: OpsJson): Settings => ({
  marginPct: ops.settings.margin_pct,
  onTimeTarget: ops.settings.on_time_target,
  minLines: ops.settings.min_lines,
  autoRescueDays: ops.settings.auto_rescue_days,
});
const rescuesOf = (ops: OpsJson) => new Set(ops.rescues.map((r) => `${r.order_id}:${r.line_index}`));
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface AdminData {
  orders: OrderJson[];
  customers: Record<string, CustomerName>;
  rescued: Set<string>;
}

/** Loads the orders and rules once for every control center page and exposes the actions. */
export function DashboardProvider({ source, children }: { source: Source; children: React.ReactNode }) {
  const [now, setNow] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [admin, setAdmin] = useState<AdminData>({ orders: [], customers: {}, rescued: new Set() });
  const [exampleRescues, setExampleRescues] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");

  const reload = useCallback(async () => {
    if (source === "example") {
      setNow(Date.now());
      return;
    }
    try {
      const [list, ops] = await Promise.all([
        api<{ orders: OrderJson[]; customers: Record<string, CustomerName> }>("/api/admin/orders"),
        api<OpsJson>("/api/admin/ops"),
      ]);
      setAdmin({ orders: list.orders, customers: list.customers, rescued: rescuesOf(ops) });
      setSettings(settingsOf(ops));
      setError("");
      setNow(Date.now());
    } catch (e) {
      setError(message(e));
      setNow((at) => at || Date.now());
    }
  }, [source]);

  useEffect(() => {
    reload();
    if (source !== "admin") return;
    const timer = setInterval(reload, 60_000);
    return () => clearInterval(timer);
  }, [reload, source]);

  const orders = useMemo<Order[]>(() => {
    if (!now) return [];
    if (source === "example") {
      return sampleOrders(now).map((o) => ({
        ...o,
        lines: o.lines.map((l) => ({ ...l, rescued: l.rescued || (l.delayDays > 0 && exampleRescues.has(`${o.id}:${l.index}`)) })),
      }));
    }
    const nameOf = (id: string) => (id ? (admin.customers[id]?.name ?? "Unknown customer") : "Deleted account");
    return admin.orders
      .map((o) => fromOrderJson(o, nameOf(o.owner_id), admin.rescued, now))
      .sort((a, b) => b.placedAt - a.placedAt);
  }, [source, now, admin, exampleRescues]);

  const run = useCallback(async (action: () => Promise<void>) => {
    try {
      await action();
      setNotice("");
    } catch (e) {
      setNotice(message(e));
    }
  }, []);

  const store = useMemo<Store>(() => {
    const counted = orders.filter(counts);
    const stats = supplierStats(counted);
    return {
      source,
      base: source === "admin" ? "/admin" : "/example",
      basis:
        source === "admin"
          ? "Stats count paid, ordering and ordered orders only; placed, failed and cancelled orders are left out."
          : `Example data with fictional customers, last ${WEEKS} weeks.`,
      now,
      error,
      notice,
      orders,
      counted,
      customers: admin.customers,
      settings,
      stats,
      advice: supplierAdvice(counted, stats, settings),
      late: lateLines(counted, now),
      money: economics(counted, settings),
      rescue: (keys) =>
        run(async () => {
          if (source === "example") {
            setExampleRescues((prev) => new Set([...prev, ...keys]));
            return;
          }
          const ops = await api<OpsJson>("/api/admin/ops", { rescue: keys });
          setAdmin((prev) => ({ ...prev, rescued: rescuesOf(ops) }));
        }),
      updateSettings: (next) =>
        run(async () => {
          if (source === "example") {
            setSettings(next);
            return;
          }
          setSettings(settingsOf(await api<OpsJson>("/api/admin/ops", { settings: next })));
        }),
      reload,
      query,
      setQuery,
    };
  }, [source, now, error, notice, orders, admin.customers, settings, query, reload, run]);

  return <Context.Provider value={store}>{children}</Context.Provider>;
}

export function useDashboard(): Store {
  const store = useContext(Context);
  if (!store) throw new Error("useDashboard must be used inside DashboardProvider");
  return store;
}
