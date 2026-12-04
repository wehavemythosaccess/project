"use client";

import { useEffect, useState } from "react";
import { useDashboard } from "@/components/dashboard/store";
import { Card, PageHead, Tag } from "@/components/dashboard/ui";
import { dateTime } from "@/lib/format";
import { DEFAULT_SETTINGS, type Settings } from "@/lib/orders";

// Admin: the real state of every integration (GET /api/admin/system) and the rules the other
// pages run on, stored in the backend (POST /api/admin/ops).

interface SystemJson {
  checks: { name: string; state: "on" | "off" | "error" | "test"; detail: string }[];
  workers: { name: string; state: string; detail: string; checked_at: string }[];
}

const FIELDS: { key: keyof Settings; label: string; unit: string; min: number; max: number; help: string }[] = [
  { key: "marginPct", label: "Sourcery margin", unit: "%", min: 0, max: 50, help: "Applied to order volume on the Spending page." },
  { key: "onTimeTarget", label: "On-time target", unit: "%", min: 50, max: 100, help: "Suppliers below it get fix advice." },
  { key: "minLines", label: "Minimum lines for advice", unit: "lines", min: 1, max: 100, help: "Smaller suppliers are skipped." },
  { key: "autoRescueDays", label: "Rescue rule threshold", unit: "days late", min: 1, max: 14, help: "Used by the rescue rule on the Tracking page." },
];

const kind = (state: string) => (state === "on" || state === "ok" ? "on" : state === "error" || state === "down" ? "late" : "off");

function Rules() {
  const { settings, updateSettings, notice } = useDashboard();
  const [draft, setDraft] = useState<Settings>(settings);
  const [busy, setBusy] = useState(false);
  useEffect(() => setDraft(settings), [settings]);
  const changed = FIELDS.some((f) => draft[f.key] !== settings[f.key]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    await updateSettings(draft);
    setBusy(false);
  };

  return (
    <Card
      title="Rules"
      note="Stored in the backend for the whole team; every page recalculates after saving"
      action={
        <button className="btn-s" type="button" onClick={() => setDraft(DEFAULT_SETTINGS)}>
          Fill in defaults
        </button>
      }
    >
      <form onSubmit={save}>
        <div className="fields">
          {FIELDS.map((f) => (
            <label key={f.key}>
              <span>{f.label}</span>
              <span className="field">
                <input
                  type="number"
                  min={f.min}
                  max={f.max}
                  value={draft[f.key]}
                  onChange={(e) => setDraft({ ...draft, [f.key]: Math.min(f.max, Math.max(f.min, Number(e.target.value) || f.min)) })}
                />
                <span className="muted small">{f.unit}</span>
              </span>
              <span className="muted small">{f.help}</span>
            </label>
          ))}
        </div>
        <div className="override-actions">
          <button className="btn" disabled={!changed || busy}>
            {busy ? "Saving…" : "Save rules"}
          </button>
          {notice && <span className="notice-line">{notice}</span>}
        </div>
      </form>
    </Card>
  );
}

export default function System() {
  const [system, setSystem] = useState<SystemJson | null>(null);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    fetch("/api/admin/system", { cache: "no-store" })
      .then(async (r) => {
        const data = await r.json().catch(() => null);
        if (!r.ok) throw new Error(data?.error ?? `The server answered ${r.status}.`);
        setSystem(data);
      })
      .catch((e) => setProblem(e instanceof Error ? e.message : String(e)));
  }, []);

  return (
    <>
      <PageHead title="System" note="Integrations as this deployment sees them, and the rules the control center runs on" />
      <Card title="Integrations" note="Checked on the server when the page loads; nothing secret is shown">
        {!system ? (
          <p className="muted">{problem ? `Could not load the checks: ${problem}` : "Checking…"}</p>
        ) : (
          <ul className="integrations">
            {system.checks.map((c) => (
              <li key={c.name}>
                <div>
                  <strong>{c.name}</strong>
                  <p className="muted small">{c.detail}</p>
                </div>
                <Tag kind={kind(c.state)}>{c.state === "test" ? "Test mode" : c.state === "on" ? "On" : c.state === "error" ? "Error" : "Off"}</Tag>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Workers" note="What the sourcing workers last reported to the backend">
        {!system ? (
          <p className="muted">{problem ? "Not available." : "Checking…"}</p>
        ) : system.workers.length === 0 ? (
          <p className="muted">No worker has reported yet.</p>
        ) : (
          <ul className="integrations">
            {system.workers.map((w) => (
              <li key={w.name}>
                <div>
                  <strong>{w.name}</strong>
                  <p className="muted small">
                    {w.detail}
                    {w.checked_at && Date.parse(w.checked_at) ? ` · ${dateTime(Date.parse(w.checked_at))}` : ""}
                  </p>
                </div>
                <Tag kind={kind(w.state)}>{w.state}</Tag>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Rules />
    </>
  );
}
