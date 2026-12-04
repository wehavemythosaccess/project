"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Card, PageHead } from "@/components/workspace/ui";
import { SOURCER_DB, SOURCER_ROUTES } from "@/lib/config";
import { ConnectMenu } from "./connect";

// MCP setup: a prompt to paste into an AI agent, which then connects itself to the Sourcery MCP
// server (in the SpacetimeDB sourcing backend) and signs in through the dashboard (OAuth, Clerk).
// Clients without OAuth get an API key made here. Connected agents, revocation and agent orders
// are on /dashboard/agents.

const MCP_URL = SOURCER_ROUTES ? `${SOURCER_ROUTES}/mcp` : null;

type Client = "claude-code" | "claude-desktop" | "cursor" | "curl";
const CLIENTS: [Client, string][] = [
  ["claude-desktop", "Claude Desktop"],
  ["cursor", "Cursor"],
  ["claude-code", "Claude Code"],
  ["curl", "Test with curl"],
];

function keySnippet(client: Client, url: string, key: string): { where: string; code: string } {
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

type Agent = "codex" | "claude-code" | "cursor" | "other";
const AGENTS: [Agent, string][] = [
  ["codex", "Codex"],
  ["claude-code", "Claude Code"],
  ["cursor", "Cursor"],
  ["other", "Other agent"],
];

const USAGE = `How to use Sourcery once it is connected:
- Send my bill of materials with source_bom (part number or value, package for passives, total quantity).
- Sourcing takes a few minutes: call get_quote about once a minute until its status is "ready".
- Show me the total for each plan (cheapest, best, fastest) and the lines that are unavailable.
- Only call place_order after I have confirmed a plan. It returns a checkout link: give it to me, I pay there myself.
- list_orders and get_order show my orders and whether they are paid.`;

function prompt(agent: Agent, url: string, origin: string): string {
  const intro = "Set up the Sourcery MCP server so you can source and order PCB parts for me.";
  switch (agent) {
    case "codex":
      return `${intro}

1. Run: codex mcp add sourcery --url ${url}
2. Run: codex mcp login sourcery
   It opens a Sourcery sign-in page in my browser. Tell me to sign in and click Allow, then wait until the command prints "Successfully logged in".
3. Run: codex mcp list and check that sourcery shows Auth "OAuth".
4. Tell me it is ready. The Sourcery tools are available in a new Codex session.

${USAGE}`;
    case "claude-code":
      return `${intro}

1. Run: claude mcp add --transport http --scope user sourcery ${url}
2. Tell me to type /mcp in Claude Code, pick "sourcery" and choose Authenticate. My browser opens a Sourcery sign-in page where I sign in and click Allow.
3. After I say it is done, run: claude mcp list and check that sourcery is connected.
4. Tell me it is ready.

${USAGE}`;
    case "cursor":
      return `${intro}

1. Open ~/.cursor/mcp.json (create it if it does not exist) and add this server under "mcpServers", keeping every server that is already there:
   "sourcery": { "url": "${url}" }
2. Tell me to open Cursor Settings → MCP, find sourcery and click its login button. My browser opens a Sourcery sign-in page where I sign in and click Allow.
3. After I say it is done, check that the sourcery tools are listed.

${USAGE}`;
    case "other":
      return `${intro}

Add a remote MCP server with these settings:
- Name: sourcery
- Transport: Streamable HTTP
- URL: ${url}
- Authentication: OAuth. The server advertises its sign-in (RFC 9728); when the browser opens, tell me to sign in to Sourcery and click Allow.
If your client cannot do OAuth, ask me for an API key from ${origin}/dashboard/mcp and send it as the header "Authorization: Bearer <key>".

Then check that the tools source_bom, get_quote, place_order, list_orders and get_order are available and tell me it is ready.

${USAGE}`;
  }
}

function Copy({ text, label = "Copy", small = false }: { text: string; label?: string; small?: boolean }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className={small ? "btn-s" : "btn"}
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

export default function McpSetup() {
  const [agent, setAgent] = useState<Agent>("codex");
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  const [client, setClient] = useState<Client>("claude-desktop");
  const [name, setName] = useState("");
  const [fresh, setFresh] = useState<{ key: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const create = async () => {
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim() || "Agent" }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error ?? "Could not create the key.");
      setFresh({ key: body.key, name: body.name });
      setName("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create the key.");
    } finally {
      setBusy(false);
    }
  };

  const url = MCP_URL ?? `https://<sourcer-host>/v1/database/${SOURCER_DB}/route/mcp`;
  const text = prompt(agent, url, origin);
  const shown = keySnippet(client, url, fresh?.key ?? "<YOUR_API_KEY>");

  return (
    <>
      <PageHead title="MCP setup" note="Copy one prompt into your AI agent and it connects itself to Sourcery">
        <ConnectMenu url={url} agentPrompt={prompt("other", url, origin)} />
      </PageHead>

      {!MCP_URL && (
        <Card title="Not connected on this deployment">
          <p className="muted">
            <code>NEXT_PUBLIC_SOURCER_URL</code> is not set, so the prompt below has a placeholder URL.
          </p>
        </Card>
      )}

      <Card
        title="Setup prompt"
        note="Paste it into a new chat with your agent"
        action={
          <div className="seg" role="tablist">
            {AGENTS.map(([id, label]) => (
              <button key={id} role="tab" aria-selected={agent === id} onClick={() => setAgent(id)}>
                {label}
              </button>
            ))}
          </div>
        }
      >
        <pre className="mcp-prompt mcp-setup-prompt">{text}</pre>
        <div className="mcp-setup-actions">
          <Copy text={text} label="Copy prompt" />
        </div>
      </Card>

      <Card title="What happens">
        <ol className="mcp-steps">
          <li>
            <strong>Paste the prompt.</strong> The agent adds the Sourcery server to its settings.
          </li>
          <li>
            <strong>Sign in when your browser opens.</strong> Sign in to Sourcery and click Allow. The agent gets its own
            key; no key to copy.
          </li>
          <li>
            <strong>Ask it to order.</strong> For example: &quot;Source the BOM in bom.csv for 10 boards with Sourcery and
            show me the totals.&quot; It places an order only after you confirm, and you pay each order yourself.
          </li>
        </ol>
        <p className="muted small mcp-note">
          Connected agents, and the orders they placed, are on the <Link href="/dashboard/agents">Agents</Link> page,
          where you can revoke one at any time.
        </p>
      </Card>

      <Card
        title="No sign-in? Use an API key"
        note="For clients without OAuth. A key acts as your account: anyone holding it can place orders that you pay for."
      >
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
            placeholder="Key name, e.g. Claude Desktop on my laptop"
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
              <strong>{fresh.name}</strong>: copy this key now. It is not shown again. The snippet below already contains
              it.
            </p>
            <div className="mcp-url">
              <code>{fresh.key}</code>
              <Copy text={fresh.key} small />
            </div>
          </div>
        )}
      </Card>

      <Card
        title="Set up a client with an API key"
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
          <Copy text={shown.code} small />
        </div>
        {!fresh && <p className="muted small mcp-note">Replace &lt;YOUR_API_KEY&gt; with your key, or create one above to fill it in.</p>}
      </Card>

      <Card title="Server">
        <div className="mcp-url">
          <code>{url}</code>
          <button className="btn-s" onClick={() => navigator.clipboard?.writeText(url)}>
            Copy URL
          </button>
        </div>
      </Card>
    </>
  );
}
