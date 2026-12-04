"use client";

import { useEffect, useState } from "react";
import { DEFAULT_SETTINGS, supplierStats, type Order, type SupplierStats } from "@/lib/orders";
import { supplierAdvice, type Recommendation } from "@/lib/report";
import { sampleOrders } from "@/lib/sample";

export interface SampleData {
  orders: Order[];
  stats: SupplierStats[];
  advice: Recommendation[];
}

/**
 * The example orders of /example with the same supplier analysis, so the landing page and the
 * example control center never disagree. Null until mounted (the dates depend on the clock).
 */
export function useSampleData(): SampleData | null {
  const [data, setData] = useState<SampleData | null>(null);

  useEffect(() => {
    const orders = sampleOrders(Date.now());
    const stats = supplierStats(orders);
    setData({ orders, stats, advice: supplierAdvice(orders, stats, DEFAULT_SETTINGS) });
  }, []);

  return data;
}
