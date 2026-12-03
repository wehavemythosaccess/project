"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Card, PageHead, Tag, eur } from "@/components/dashboard/ui";
import type { AgentKey, AgentOrder } from "@/app/api/agents/route";

// Setup for the Sourcery MCP server, which runs inside the SpacetimeDB sourcing backend:
// API keys, copy-paste config for agent clients, and the orders agents placed.

const TOOLS: [string, string][] = [
  ["source_bom", "Starts sourcing a BOM and returns a quote id"],
  ["get_quote", "Offers per line and the total for each plan; poll until ready"],
  ["place_order", "Orders a ready quote with one plan and returns the Creem checkout link"],
  ["list_orders", "The account's orders, newest first"],
  ["get_order", "One order with its lines and payment state"],
];

type Client = "claude-code" | "claude-desktop" | "cursor" | "curl";
const CLIENTS: [Client, string][] = [
  ["claude-code", "Claude Code"],
  ["claude-desktop", "Claude Desktop"],
  ["cursor", "Cursor"],
  ["curl", "Test with curl"],
];

function snippet(client: Client, url: string, key: string): { where: string; code: string } {
  switch (client) {
    case "claude-code":
      return {
        where: "Run in a terminal. Add --scope user to use it in every project.",
        code: `claude mcp add --transport http sourcery ${url} \\\n  --header "Authorization: Bearer ${key}"`,
      };
    case "claude-desktop":
      return {
        where: "Settings → Developer → Edit Config (claude_desktop_config.json), then restart Claude. Needs Node.js.",
        code: JSON.stringify(
          {
            mcpServers: {
              sourcery: {
                command: "npx",
                args: ["-y", "mcp-remote", url, "--header", "Authorization:${AUTH_HEADER}"],
                env: { AUTH_HEADER: `Bearer ${key}` },
              },
            },
          },
          null,
          2,
        ),
      };
    case "cursor":
      return {
        where: "Add to ~/.cursor/mcp.json (all projects) or .cursor/mcp.json (one project).",
        code: JSON.stringify(
          { mcpServers: { sourcery: { url, headers: { Authorization: `Bearer ${key}` } } } },
          null,
          2,
        ),
      };
    case "curl":
      return {
        where: "Lists the tools. A 401 means the key is wrong or revoked.",
        code:
          `curl -s ${url} \\\n  -H "Authorization: Bearer ${key}" \\\n  -H "Content-Type: application/json" \\\n` +
          `  -H "Accept: application/json, text/event-stream" \\\n` +
          `  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`,
      };
  }
}

function Copy({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="btn-s"
      onClick={() => {
        navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}

const when = (iso: string | null) =>
  iso ? new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)) : "never";

type State = { mcpUrl: string | null; configured: boolean; keys: AgentKey[]; orders: AgentOrder[] } | { problem: 401 | 500 } | null;

export default function Agents() {
  const [state, setState] = useState<State>(null);
  const [name, setName] = useState("");
  const [fresh, setFresh] = useState<{ key: string; name: string } | null>(null);
  const [client, setClient] = useState<Client>("claude-code");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = () =>
    fetch("/api/agents")
      .then(async (r) => (r.ok ? await r.json() : { problem: r.status === 401 ? 401 : 500 }))
      .then(setState)
      .catch(() => setState({ problem: 500 }));

  useEffect(() => {
    load();
  }, []);

  const create = async () => {
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim() || "Agent" }),
      });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error ?? "Could not create the key.");
      setFresh({ key: body.key, name: body.name });
      setName("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create the key.");
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    if (!confirm("Revoke this key? Agents using it stop working at once.")) return;
    await fetch(`/api/agents?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    await load();
  };

  const url = state && "mcpUrl" in state && state.mcpUrl ? state.mcpUrl : "https://<sourcer-host>/v1/database/sourcer/route/mcp";
  const shown = snippet(client, url, fresh?.key ?? "<YOUR_API_KEY>");

  return (
    <>
      <PageHead title="Agents" note="Let an AI agent source and order parts through the Sourcery MCP server" />

      <Card title="MCP server" note="Runs inside the SpacetimeDB sourcing backend · Streamable HTTP · API key">
        <div className="mcp-url">
          <code>{url}</code>
          <Copy text={url} />
        </div>
        <ul className="integrations mcp-tools">
          {TOOLS.map(([tool, what]) => (
            <li key={tool}>
              <code>{tool}</code>
              <span className="muted small">{what}</span>
            </li>
          ))}
        </ul>
        <p className="muted small mcp-note">
          The agent never pays. <code>place_order</code> returns a Creem checkout link and the parts are ordered once
          you pay there. Orders placed by your agents are listed at the bottom of this page.
        </p>
      </Card>

      <Card title="1 · Create an API key" note="A key acts as your account. Anyone holding it can place orders that you pay for.">
        {!state && <p className="muted">Loading…</p>}
        {state && "problem" in state && state.problem === 401 && (
          <div className="account-empty">
            <p className="muted">Sign in to create a key. Orders placed with it belong to your account.</p>
            <Link className="btn" href="/sign-in?redirect_url=/dashboard/agents">
              Sign in
            </Link>
          </div>
        )}
        {state && "problem" in state && state.problem === 500 && (
          <p className="muted">The server could not read the database. Try again in a moment.</p>
        )}
        {state && "configured" in state && !state.configured && (
          <p className="muted">
            The MCP server is not connected on this deployment. It needs <code>NEXT_PUBLIC_SOURCER_URL</code> and{" "}
            <code>SOURCER_MCP_SECRET</code> here, and the same secret on the sourcing backend.
          </p>
        )}
        {state && "configured" in state && state.configured && (
          <>
            <form
              className="mcp-create"
              onSubmit={(e) => {
                e.preventDefault();
                create();
              }}
            >
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Key name, e.g. Claude Code on my laptop"
                maxLength={60}
                aria-label="Key name"
              />
              <button className="btn" disabled={busy}>
                {busy ? "Creating…" : "Create key"}
              </button>
            </form>
            {error && <p className="mcp-error small">{error}</p>}
            {fresh && (
              <div className="mcp-fresh">
                <p className="small">
                  <strong>{fresh.name}</strong>: copy this key now. It is not shown again. The snippets below already
                  contain it.
                </p>
                <div className="mcp-url">
                  <code>{fresh.key}</code>
                  <Copy text={fresh.key} />
                </div>
              </div>
            )}
            {state.keys.length > 0 ? (
              <ul className="integrations mcp-keys">
                {state.keys.map((k) => (
                  <li key={k.id}>
                    <div>
                      <strong>{k.name}</strong>
                      <p className="muted small">
                        <code>{k.prefix}…</code> · created {when(k.createdAt)} · last used {when(k.lastUsedAt)}
                      </p>
                    </div>
                    <button className="btn-s danger" onClick={() => revoke(k.id)}>
                      Revoke
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted small mcp-note">No keys yet.</p>
            )}
          </>
        )}
      </Card>

      <Card
        title="2 · Connect your agent"
        action={
          <div className="seg" role="tablist">
            {CLIENTS.map(([id, label]) => (
              <button key={id} role="tab" aria-selected={client === id} onClick={() => setClient(id)}>
                {label}
              </button>
            ))}
          </div>
        }
      >
        <p className="muted small">{shown.where}</p>
        <div className="mcp-code">
          <pre>{shown.code}</pre>
          <Copy text={shown.code} />
        </div>
        {!fresh && <p className="muted small mcp-note">Replace &lt;YOUR_API_KEY&gt; with your key, or create one above to fill it in.</p>}
      </Card>

      <Card title="3 · Ask it to order" note="For example">
        <pre className="mcp-prompt">
          Source the BOM in bom.csv for 10 boards of &quot;motor-driver-v3&quot; with Sourcery, show me the cheapest and
          fastest totals, and once I pick one place the order and give me the payment link.
        </pre>
      </Card>

      {state && "orders" in state && state.orders.length > 0 && (
        <Card title="Orders placed by your agents" note="Paid once you complete the Creem checkout">
          <ul className="integrations mcp-keys">
            {state.orders.map((o) => (
              <li key={o.orderId}>
                <div>
                  <strong>{o.board}</strong>
                  <p className="muted small">
                    <code>{o.orderId}</code> · {o.mode} · {o.lineCount} lines · {when(o.placedAt)}
                  </p>
                </div>
                <div className="mcp-order-side">
                  <span>{eur(o.totalEur)}</span>
                  {o.paid ? (
                    <Tag kind="on">{o.status === "ordered" ? "Ordered" : "Paid"}</Tag>
                  ) : o.status === "failed" || o.status === "cancelled" ? (
                    <Tag kind="off">{o.status === "failed" ? "Failed" : "Cancelled"}</Tag>
                  ) : o.checkoutUrl ? (
                    <a className="btn-s" href={o.checkoutUrl} target="_blank" rel="noreferrer">
                      Pay
                    </a>
                  ) : (
                    <Tag kind="off">Demo, unpaid</Tag>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
