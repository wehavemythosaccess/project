"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { watchOrders } from "@/lib/sourcer/orderFeed";
import {
  DEFAULT_SETTINGS,
  economics,
  getOrders,
  lateLines,
  loadSettings,
  rescueLines,
  resetLocalData,
  saveSettings,
  supplierAdvice,
  supplierStats,
  type Advice,
  type Economics,
  type LateLine,
  type Order,
  type Settings,
  type SupplierStats,
} from "@/lib/orders";

interface Store {
  /** Epoch ms the data was loaded at; 0 while loading. */
  now: number;
  orders: Order[];
  settings: Settings;
  stats: SupplierStats[];
  advice: Advice[];
  late: LateLine[];
  money: Economics;
  rescue: (keys: string[]) => void;
  updateSettings: (settings: Settings) => void;
  reset: () => void;
  /** Text typed into the search box in the top bar. */
  query: string;
  setQuery: (query: string) => void;
}

const Context = createContext<Store | null>(null);

/** Loads orders and settings once for every dashboard page and exposes the actions. */
export function DashboardProvider({ children }: { children: React.ReactNode }) {
  const [now, setNow] = useState(0);
  const [localOrders, setOrders] = useState<Order[]>([]);
  const [liveOrders, setLiveOrders] = useState<Order[]>([]);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [query, setQuery] = useState("");

  const load = useCallback(async () => {
    const at = Date.now();
    setSettings(loadSettings());
    setOrders(await getOrders(at));
    setNow(at);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => watchOrders(setLiveOrders), []);

  const orders = useMemo(() => {
    if (!liveOrders.length) return localOrders;
    const local = new Map(localOrders.map((o) => [o.id, o]));
    const merged = liveOrders.map((o) => {
      const mine = local.get(o.id);
      if (!mine || mine.lines.length !== o.lines.length) return o;
      return {
        ...o,
        lines: o.lines.map((l, i) => ({
          ...l,
          category: mine.lines[i].category,
          origin: mine.lines[i].origin,
          carrier: mine.lines[i].carrier,
        })),
      };
    });
    const ids = new Set(liveOrders.map((o) => o.id));
    return [...merged, ...localOrders.filter((o) => !ids.has(o.id))].sort((a, b) => b.placedAt - a.placedAt);
  }, [localOrders, liveOrders]);

  const store = useMemo<Store>(() => {
    const stats = supplierStats(orders);
    return {
      now,
      orders,
      settings,
      stats,
      advice: supplierAdvice(stats, settings),
      late: lateLines(orders, now),
      money: economics(orders, settings),
      rescue: (keys) => {
        rescueLines(keys);
        load();
      },
      updateSettings: (next) => {
        saveSettings(next);
        setSettings(next);
      },
      reset: () => {
        resetLocalData();
        load();
      },
      query,
      setQuery,
    };
  }, [now, orders, settings, query, load]);

  return <Context.Provider value={store}>{children}</Context.Provider>;
}

export function useDashboard(): Store {
  const store = useContext(Context);
  if (!store) throw new Error("useDashboard must be used inside DashboardProvider");
  return store;
}
