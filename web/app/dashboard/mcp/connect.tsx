"use client";

import { useEffect, useRef, useState } from "react";
import "./connect.css";

// "Connect Sourcery" menu on /dashboard/mcp. Claude Code, Codex and T3 Code open through their deep
// links with a setup prompt filled in (the prompt is for the agent, so the page never shows it).
// Cursor and VS Code install the server directly through their MCP install links. The last item
// copies the generic prompt for any other agent.

const USAGE = `How to use Sourcery once it is connected:
- Send my bill of materials with source_bom (part number or value, package for passives, total quantity).
- Sourcing takes a few minutes: call get_quote about once a minute until its status is "ready".
- Show me the total for each plan (cheapest, best, fastest) and the lines that are unavailable.
- Only call place_order after I have confirmed a plan. It returns a checkout link: give it to me, I pay there myself.
- list_orders and get_order show my orders and whether they are paid.`;

const INTRO = "Set up the Sourcery MCP server so you can source and order PCB parts for me.";

function claudeCodePrompt(url: string): string {
  return `${INTRO}

1. Run: claude mcp add --transport http --scope user sourcery ${url}
2. Tell me to type /mcp, pick "sourcery" and choose Authenticate. My browser opens a Sourcery sign-in page where I sign in and click Allow.
3. After I say it is done, run: claude mcp list and check that sourcery is connected.
4. Tell me it is ready.

${USAGE}`;
}

function codexPrompt(url: string): string {
  return `${INTRO}

1. Run: codex mcp add sourcery --url ${url}
2. Run: codex mcp login sourcery
   It opens a Sourcery sign-in page in my browser. Tell me to sign in and click Allow, then wait until the command prints "Successfully logged in".
3. Run: codex mcp list and check that sourcery shows Auth "OAuth".
4. Tell me it is ready. The Sourcery tools are available in a new session.

${USAGE}`;
}

function genericPrompt(url: string): string {
  return `${INTRO}

Add a remote MCP server to the agent you run in (for example with "claude mcp add --transport http --scope user sourcery ${url}" in Claude Code or "codex mcp add sourcery --url ${url}" in Codex) with these settings:
- Name: sourcery
- Transport: Streamable HTTP
- URL: ${url}
- Authentication: OAuth. The server advertises its sign-in (RFC 9728); when the browser opens, tell me to sign in to Sourcery and click Allow.

Then check that the tools source_bom, get_quote, place_order, list_orders and get_order are available and tell me it is ready.

${USAGE}`;
}

type Client = { id: string; label: string; href: (url: string) => string; icon: React.ReactNode };

const q = encodeURIComponent;

const CLIENTS: Client[] = [
  {
    id: "claude",
    label: "Claude Code",
    href: (url) => `claude-cli://open?q=${q(claudeCodePrompt(url))}`,
    icon: <ClaudeIcon />,
  },
  {
    id: "codex",
    label: "Codex",
    href: (url) => `codex://threads/new?prompt=${q(codexPrompt(url))}`,
    icon: <OpenAiIcon />,
  },
  {
    id: "t3",
    label: "T3 Code",
    href: (url) => `t3code://new?prompt=${q(genericPrompt(url))}`,
    icon: <T3Icon />,
  },
  {
    id: "cursor",
    label: "Cursor",
    href: (url) => `cursor://anysphere.cursor-deeplink/mcp/install?name=sourcery&config=${q(btoa(JSON.stringify({ url })))}`,
    icon: <CursorIcon />,
  },
  {
    id: "vscode",
    label: "VS Code",
    href: (url) => `vscode:mcp/install?${q(JSON.stringify({ name: "sourcery", type: "http", url }))}`,
    icon: <CopilotIcon />,
  },
];

export function ConnectMenu({ url }: { url: string }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 4000);
    return () => clearTimeout(t);
  }, [copied]);

  return (
    <div className="connect" ref={root}>
      <button className="connect-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="connect-stack" aria-hidden>
          {CLIENTS.slice(0, 3).map((c) => (
            <span key={c.id} className={`connect-logo ${c.id}`}>
              {c.icon}
            </span>
          ))}
        </span>
        Connect Sourcery
        <svg className="connect-chevron" viewBox="0 0 16 16" aria-hidden>
          <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && (
        <div className="connect-menu" role="menu">
          {CLIENTS.map((c) => (
            <a key={c.id} role="menuitem" className="connect-item" href={c.href(url)} onClick={() => setOpen(false)}>
              <span className={`connect-logo ${c.id}`} aria-hidden>
                {c.icon}
              </span>
              <span className="connect-label">{c.label}</span>
              <svg className="connect-arrow" viewBox="0 0 16 16" aria-hidden>
                <path d="M5 11l6-6M6 5h5v5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </a>
          ))}
          <div className="connect-sep" role="separator" />
          <button
            role="menuitem"
            className="connect-item connect-agents"
            onClick={() => {
              navigator.clipboard?.writeText(genericPrompt(url)).then(() => setCopied(true));
              setOpen(false);
            }}
          >
            <svg className="connect-copy" viewBox="0 0 20 20" aria-hidden>
              <rect x="7" y="7" width="10" height="10" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <path d="M13 4.5V4a1 1 0 00-1-1H4a1 1 0 00-1 1v8a1 1 0 001 1h.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <span className="connect-label">Setup for other agents</span>
          </button>
        </div>
      )}

      {copied && (
        <p className="connect-hint small" role="status">
          Setup prompt copied. Paste it into your agent.
        </p>
      )}
    </div>
  );
}

function T3Icon() {
  return (
    <svg viewBox="0 0 24 24">
      <text x="12" y="16.2" textAnchor="middle" fill="currentColor" fontSize="12" fontWeight="700" fontFamily="ui-sans-serif, system-ui, sans-serif">
        T3
      </text>
    </svg>
  );
}

function OpenAiIcon() {
  return (
    <svg viewBox="0 0 24 24">
      <path
        fill="currentColor"
        d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"
      />
    </svg>
  );
}

function ClaudeIcon() {
  return (
    <svg viewBox="0 0 24 24">
      <path
        fill="currentColor"
        d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z"
      />
    </svg>
  );
}

function CursorIcon() {
  return (
    <svg viewBox="0 0 24 24">
      <path fill="currentColor" opacity=".55" d="M11.925 24l10.425-6-10.425-6L1.5 18l10.425 6z" />
      <path fill="currentColor" opacity=".3" d="M22.35 18V6L11.925 0v12l10.425 6z" />
      <path fill="currentColor" opacity=".75" d="M11.925 0L1.5 6v12l10.425-6V0z" />
      <path fill="currentColor" opacity=".85" d="M22.35 6L11.925 24V12L22.35 6z" />
      <path fill="currentColor" d="M22.35 6l-10.425 6L1.5 6h20.85z" />
    </svg>
  );
}

function CopilotIcon() {
  return (
    <svg viewBox="0 0 24 24">
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M19.245 5.364c1.322 1.36 1.877 3.216 2.11 5.817.622 0 1.2.135 1.592.654l.73.964c.21.278.323.61.323.955v2.62c0 .339-.173.669-.453.868C20.239 19.602 16.157 21.5 12 21.5c-4.6 0-9.205-2.583-11.547-4.258-.28-.2-.452-.53-.453-.868v-2.62c0-.345.113-.679.321-.956l.73-.963c.392-.517.974-.654 1.593-.654l.029-.297c.25-2.446.81-4.213 2.082-5.52 2.461-2.54 5.71-2.851 7.146-2.864h.198c1.436.013 4.685.323 7.146 2.864zm-7.244 4.328c-.284 0-.613.016-.962.05-.123.447-.305.85-.57 1.108-1.050 1.023-2.316 1.18-2.994 1.18-.638 0-1.306-.13-1.851-.464-.516.165-1.012.403-1.044.996a65.882 65.882 0 00-.063 2.884l-.002.48c-.002.563-.005 1.126-.013 1.69.002.326.204.63.51.765 2.482 1.102 4.83 1.657 6.99 1.657 2.156 0 4.504-.555 6.985-1.657a.854.854 0 00.51-.766c.03-1.682.006-3.372-.076-5.053-.031-.596-.528-.83-1.046-.996-.546.333-1.212.464-1.85.464-.677 0-1.942-.157-2.993-1.18-.266-.258-.447-.661-.57-1.108-.32-.032-.64-.049-.96-.05zm-2.525 4.013c.539 0 .976.426.976.95v1.753c0 .525-.437.95-.976.95a.964.964 0 01-.976-.95v-1.752c0-.525.437-.951.976-.951zm5 0c.539 0 .976.426.976.95v1.753c0 .525-.437.95-.976.95a.964.964 0 01-.976-.95v-1.752c0-.525.437-.951.976-.951zM7.635 5.087c-1.05.102-1.935.438-2.385.906-.975 1.037-.765 3.668-.21 4.224.405.394 1.17.657 1.995.657h.09c.649-.013 1.785-.176 2.73-1.11.435-.41.705-1.433.675-2.47-.03-.834-.27-1.52-.63-1.813-.39-.336-1.275-.482-2.265-.394zm6.465.394c-.36.292-.6.98-.63 1.813-.03 1.037.24 2.06.675 2.47.968.957 2.136 1.104 2.776 1.11h.044c.825 0 1.59-.263 1.995-.657.555-.556.765-3.187-.21-4.224-.45-.468-1.335-.804-2.385-.906-.99-.088-1.875.058-2.265.394zM12 7.615c-.24 0-.525.015-.84.044.03.16.045.336.06.526l-.001.159a2.94 2.94 0 01-.014.25c.225-.022.425-.027.612-.028h.366c.187 0 .387.006.612.028-.015-.146-.015-.277-.015-.409.015-.19.03-.365.06-.526a9.29 9.29 0 00-.84-.044z"
      />
    </svg>
  );
}
