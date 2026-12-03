"use client";

import { useEffect, useState } from "react";
import {
  getOrders,
  loadSettings,
  supplierAdvice,
  supplierStats,
  type Advice,
  type Order,
  type SupplierStats,
} from "@/lib/orders";

export interface SampleData {
  orders: Order[];
  stats: SupplierStats[];
  advice: Advice[];
}

/**
 * The orders the control center shows, with the same supplier analysis,
 * so the landing page and the dashboard never disagree. Null until loaded.
 */
export function useSampleData(): SampleData | null {
  const [data, setData] = useState<SampleData | null>(null);

  useEffect(() => {
    let live = true;
    getOrders(Date.now()).then((orders) => {
      if (!live) return;
      const stats = supplierStats(orders);
      setData({ orders, stats, advice: supplierAdvice(stats, loadSettings()) });
    });
    return () => {
      live = false;
    };
  }, []);

  return data;
}
