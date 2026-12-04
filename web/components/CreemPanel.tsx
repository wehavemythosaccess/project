"use client";

import styles from "./CreemPanel.module.css";

/** The promo code sent with the Creem checkout (POST /api/checkout checks it on the server). */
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
