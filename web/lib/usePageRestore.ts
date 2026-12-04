"use client";

import { useEffect, useRef } from "react";

/**
 * Calls `onRestore` when the browser shows this page again from its back/forward cache, as it
 * does when the user leaves a Creem checkout with the back button. The page comes back exactly
 * as it was left, so a button that was busy redirecting would keep spinning without this.
 */
export function usePageRestore(onRestore: () => void) {
  const callback = useRef(onRestore);
  useEffect(() => {
    callback.current = onRestore;
  });
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) callback.current();
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);
}
