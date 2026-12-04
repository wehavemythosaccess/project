"use client";

import { useAuth } from "@clerk/nextjs";
import { useEffect, useRef } from "react";
import type { Placement } from "@/lib/types";

interface Board {
  name: string;
  placements: Placement[];
  lines: number;
  /** True once the board has been sourced: only then is it kept. */
  sourced: boolean;
  /** Shows a saved board. */
  open: (placements: Placement[], name: string) => void;
}

/**
 * For signed-in customers: keeps every board they source in their account, and opens a saved
 * board when the page is reached with `?board=<id>`. Orders are stored on the server when they
 * are placed (POST /api/orders), not here.
 */
export function useAccountSync({ name, placements, lines, sourced, open }: Board) {
  const { isSignedIn } = useAuth();
  const saved = useRef("");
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
        saved.current = `${board.name}|${board.placements.length}`; // already in the account
        open(board.placements, board.name);
      })
      .catch(() => undefined);
  }, [isSignedIn, open]);

  useEffect(() => {
    if (!isSignedIn || !sourced || placements.length === 0) return;
    const key = `${name}|${placements.length}`;
    if (saved.current === key) return;
    saved.current = key;
    fetch("/api/account/boards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, placements, lines }),
    }).catch(() => undefined); // saving to the account never blocks the order
  }, [isSignedIn, sourced, name, placements, lines]);
}
