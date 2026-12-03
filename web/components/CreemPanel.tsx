"use client";

import { useState } from "react";
import styles from "./CreemPanel.module.css";

// What a paid order can do through Creem: open the customer portal, claim the
// money-back guarantee (a full refund) and subscribe to monitoring.

export interface Receipt {
  /** The signed query string Creem appended to the success redirect. */
  query: string;
  orderId: string | null;
  portalUrl: string | null;
  testMode: boolean;
}

const post = async (path: string, receipt: string) => {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ receipt }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? "Creem request failed.");
  return data;
};

export function PromoField({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  return (
    <label className={styles.promo}>
      <span className="label dim">Promo code</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value.toUpperCase())}
        placeholder="HACKATHON10"
        maxLength={24}
        disabled={disabled}
        spellCheck={false}
        autoComplete="off"
      />
    </label>
  );
}

export default function CreemPanel({
  receipt,
  lateCount,
  subscribed,
  beforeLeave,
}: {
  receipt: Receipt;
  lateCount: number;
  subscribed: boolean;
  /** Called right before the browser leaves for a Creem page. */
  beforeLeave: () => void;
}) {
  const [refund, setRefund] = useState<"idle" | "busy" | "done">("idle");
  const [subscribing, setSubscribing] = useState(false);
  const [error, setError] = useState("");

  const claim = async () => {
    setRefund("busy");
    setError("");
    try {
      await post("/api/creem/refund", receipt.query);
      setRefund("done");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Refund failed.");
      setRefund("idle");
    }
  };

  const subscribe = async () => {
    setSubscribing(true);
    setError("");
    try {
      const { url } = await post("/api/creem/subscribe", receipt.query);
      beforeLeave();
      window.location.assign(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Checkout failed.");
      setSubscribing(false);
    }
  };

  return (
    <section className={styles.panel} aria-label="Payment and billing">
      <div className={styles.card}>
        <p className="label dim">Receipt</p>
        <p className={styles.text}>
          Paid via Creem{receipt.testMode ? " (test mode)" : ""}
          {receipt.orderId ? ` · ${receipt.orderId}` : ""}
        </p>
        {receipt.portalUrl ? (
          <a className="btn small ghost" href={receipt.portalUrl} target="_blank" rel="noreferrer">
            Invoices and billing ↗
          </a>
        ) : null}
      </div>

      <div className={styles.card}>
        <p className="label dim">On-time guarantee</p>
        <p className={styles.text}>
          {refund === "done"
            ? "Refund issued through Creem. It returns to the card you paid with."
            : lateCount > 0
              ? `${lateCount} ${lateCount === 1 ? "line is" : "lines are"} running late. You can take your money back.`
              : "If a line runs late, you can take your money back here."}
        </p>
        {refund !== "done" && lateCount > 0 ? (
          <button className="btn small ghost" disabled={refund === "busy"} onClick={claim}>
            {refund === "busy" ? "Refunding…" : "Refund this order"}
          </button>
        ) : null}
      </div>

      <div className={styles.card}>
        <p className="label dim">Sourcery Monitor</p>
        <p className={styles.text}>
          {subscribed
            ? "Monitoring is active. Manage the subscription in the Creem portal."
            : "Tracking, risk alerts and automatic rescue orders. €49 a month, 14 days free."}
        </p>
        {subscribed ? null : (
          <button className="btn small" disabled={subscribing} onClick={subscribe}>
            {subscribing ? "Opening Creem…" : "Start free trial"}
          </button>
        )}
      </div>

      {error ? <p className={`${styles.error} label`}>{error}</p> : null}
    </section>
  );
}
