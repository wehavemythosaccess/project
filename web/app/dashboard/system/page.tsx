"use client";

import { useEffect, useState } from "react";
import { useDashboard } from "@/components/dashboard/store";
import { Card, PageHead, Tag } from "@/components/dashboard/ui";
import { DEFAULT_SETTINGS, type Settings } from "@/lib/orders";

const FIELDS: { key: keyof Settings; label: string; unit: string; min: number; max: number; help: string }[] = [
  { key: "marginPct", label: "Sourcery margin", unit: "%", min: 0, max: 50, help: "Applied to order volume on the Spending page." },
  { key: "onTimeTarget", label: "On-time target", unit: "%", min: 50, max: 100, help: "Suppliers below it get fix advice." },
  { key: "minLines", label: "Minimum lines for advice", unit: "lines", min: 1, max: 100, help: "Smaller suppliers are skipped." },
  { key: "autoRescueDays", label: "Rescue rule threshold", unit: "days late", min: 1, max: 14, help: "Used by the rescue rule on the Tracking page." },
];

export default function System() {
  const { settings, updateSettings, reset } = useDashboard();
  const [creem, setCreem] = useState<"off" | "test" | "live" | "unknown">("unknown");

  useEffect(() => {
    fetch("/api/status")
      .then((r) => r.json())
      .then((s) => setCreem(s.creem))
      .catch(() => setCreem("unknown"));
  }, []);

  const integrations: [string, string, boolean, string][] = [
    ["Creem", "Checkout and payments", creem === "test" || creem === "live",
      creem === "live" ? "Connected, live mode" : creem === "test" ? "Connected, test mode" : creem === "off" ? "Not configured: orders take no payment" : "Status unavailable"],
    ["Keenable", "Sourcing and reliability index", false, "Not connected: offers and the index are simulated"],
    ["Distributor feeds", "Mouser, DigiKey, TME, LCSC prices and stock", false, "Not connected: prices are simulated"],
    ["Order store", "Shared database for orders and rescues", false, "Not connected: data lives in this browser"],
    ["Carrier tracking", "DHL and others", false, "Not connected: delays are simulated"],
  ];

  return (
    <>
      <PageHead title="System" note="Integrations and the rules the rest of the dashboard runs on" />
      <Card title="Integrations">
        <ul className="integrations">
          {integrations.map(([name, role, on, state]) => (
            <li key={name}>
              <div>
                <strong>{name}</strong>
                <p className="muted small">{role}</p>
              </div>
              <Tag kind={on ? "on" : "off"}>{state}</Tag>
            </li>
          ))}
        </ul>
      </Card>

      <Card
        title="Rules"
        note="Saved in this browser; every page recalculates at once"
        action={
          <button className="btn-s" onClick={() => updateSettings(DEFAULT_SETTINGS)}>
            Restore defaults
          </button>
        }
      >
        <div className="fields">
          {FIELDS.map((f) => (
            <label key={f.key}>
              <span>{f.label}</span>
              <span className="field">
                <input
                  type="number"
                  min={f.min}
                  max={f.max}
                  value={settings[f.key]}
                  onChange={(e) => {
                    const value = Math.min(f.max, Math.max(f.min, Number(e.target.value) || f.min));
                    updateSettings({ ...settings, [f.key]: value });
                  }}
                />
                <span className="muted small">{f.unit}</span>
              </span>
              <span className="muted small">{f.help}</span>
            </label>
          ))}
        </div>
      </Card>

      <Card title="Local data" note="Demo orders, rescues and rules stored in this browser">
        <button
          className="btn-s danger"
          onClick={() => {
            if (window.confirm("Delete the demo orders, rescues and rules stored in this browser? This cannot be undone.")) reset();
          }}
        >
          Delete local data
        </button>
      </Card>
    </>
  );
}
