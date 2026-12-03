"use client";

import { useAuth } from "@clerk/nextjs";
import { useEffect, useRef } from "react";
import type { BomLine, Mode, Placement, SourcedItem } from "@/lib/types";

interface DemoState {
  name: string;
  placements: Placement[];
  lines: BomLine[];
  sourced: Record<string, SourcedItem>;
  phase: string;
  mode: Mode;
  today: number;
  paid: boolean;
  /** Starts the demo on a saved board. */
  open: (placements: Placement[], name: string) => void;
}

const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(
    () => undefined, // saving to the account never blocks the demo
  );

/**
 * For signed-in customers: keeps every board they load and every order they place in their
 * account, and opens a saved board when the page is reached with `?board=<id>`.
 */
export function useAccountSync({ name, placements, lines, sourced, phase, mode, today, paid, open }: DemoState) {
  const { isSignedIn } = useAuth();
  const savedBoard = useRef("");
  const savedOrder = useRef("");
  const opened = useRef(false);

  useEffect(() => {
    if (!isSignedIn || opened.current) return;
    const id = new URLSearchParams(window.location.search).get("board");
    if (!id) return;
    opened.current = true;
    fetch(`/api/account/boards/${encodeURIComponent(id)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((board) => {
        if (!board) return;
        savedBoard.current = `${board.name}|${board.placements.length}`; // already in the account
        open(board.placements, board.name);
        document.getElementById("demo")?.scrollIntoView();
      })
      .catch(() => undefined);
  }, [isSignedIn, open]);

  // A board counts once it has been sourced.
  useEffect(() => {
    if (!isSignedIn || phase !== "ready" || placements.length === 0) return;
    const key = `${name}|${placements.length}`;
    if (savedBoard.current === key) return;
    savedBoard.current = key;
    post("/api/account/boards", { name, placements, lines: lines.length });
  }, [isSignedIn, phase, name, placements, lines]);

  useEffect(() => {
    if (!isSignedIn || phase !== "ordered" || !today) return;
    const key = `${today}|${paid}`;
    if (savedOrder.current === key) return;
    savedOrder.current = key;
    const items = lines.flatMap((line) => {
      const offer = sourced[line.id]?.offers[mode];
      if (!offer) return [];
      return { part: line.val, qty: line.qty, supplier: offer.supplier, unitPrice: offer.unitPrice, leadDays: offer.leadDays };
    });
    post("/api/account/orders", {
      id: `SO-${String(today).slice(-8)}`,
      boardName: name,
      mode,
      paid,
      totalCents: Math.round(items.reduce((sum, l) => sum + l.unitPrice * l.qty, 0) * 100),
      lines: items,
    });
  }, [isSignedIn, phase, today, paid, name, mode, lines, sourced]);
}
