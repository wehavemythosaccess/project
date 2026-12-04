# Sourcery

**Hardware shipped like software.** Upload a PCB design or a BOM, watch every part get sourced live on a 3D model of the board, and order the whole build with one click.

- **Web app:** https://sourcery.ch
- **Sourcing backend (SpacetimeDB):** https://sourcer.strau.org
- **Agent MCP:** `https://sourcer.strau.org/v1/database/sourcer/route/mcp`, setup at [/dashboard/mcp](https://sourcery.ch/dashboard/mcp)

## What it does

- **One-click BOM ordering.** Every line gets suppliers, prices and delivery dates (LCSC, Mouser, DigiKey, Farnell, RS, Rutronik and more). Pay for the whole build through Creem.
- **Live sourcing on the board.** The 3D view (KiCad → GLB) fades parts in as they are sourced; the table below fills up line by line.
- **Supply chain risk.** Keenable web search flags obsolete and backordered parts and suggests drop-in replacements the customer can pick.
- **Control center.** `/dashboard` tracks orders, spending, suppliers and delivery status after ordering.
- **For agents.** Codex, Claude Code and other MCP clients sign in over OAuth (Clerk) and can quote and order boards.

The original idea is in [`kontext/transcript-mvp-hardware-procurement.md`](kontext/transcript-mvp-hardware-procurement.md).

## Repo layout

| Path | What |
|---|---|
| [`web/`](web/) | Next.js 16 app: landing page, `/dashboard`, `/slides`, API routes (Creem checkout and webhooks, Mouser orders, OAuth for agents). Clerk auth, Neon Postgres. Deployed on Vercel. |
| [`sourcer-backend/`](sourcer-backend/) | SpacetimeDB module plus a Python worker that runs Keenable queries per BOM line and streams results to the browser. Spec in [`CONTRACT.md`](sourcer-backend/CONTRACT.md). Deployed to `sourcer.strau.org` by [`sourcer-deploy.yml`](.github/workflows/sourcer-deploy.yml) on every push to `main`. |
| [`studio/server/`](studio/server/) | `kicad-cli` as a service: POST a `.kicad_pcb` or project zip, get a GLB back for the 3D view. |
| [`bundle-mcp/`](bundle-mcp/) | CLI that reads a website's JS bundle, finds the API calls it makes and serves them as an MCP server for agents. |
| [`test-subject/`](test-subject/) | Demo board: ODRI uDriver v3 (KiCad source, Gerbers, 3D models). |
| [`kontext/`](kontext/), [`docs/`](docs/) | Product notes and design docs. |

## Run it

Web app:

```bash
cd web
npm ci
npm run dev     # http://localhost:3000
npm run build   # the check; must pass before a PR
```

Environment (set in Vercel, or `web/.env.local` locally): Clerk keys, `DATABASE_URL`, `CREEM_*`, `MOUSER_*`, `NEXT_PUBLIC_SOURCER_URL`, `NEXT_PUBLIC_SOURCER_DB`, `SOURCER_TOKEN`, `SOURCER_MCP_SECRET`, `VERDA_PCB_EXPORT_URL`, and for the part chat on the schematic page `VERDA_INFERENCE_KEY` (or `VERDA_INFERENCE_API_KEY`; optional `VERDA_INFERENCE_BASE_URL`, `VERDA_INFERENCE_MODEL`). Never commit them.

Sourcing backend: see the quickstart in [`sourcer-backend/README.md`](sourcer-backend/README.md) (local SpacetimeDB, worker identity, publish, worker, sample BOM).

## Contributing

Several people and coding agents work on this repo at once. Read [`AGENTS.md`](AGENTS.md) first: claim work in issue #1, one worktree and branch per agent, everything lands on `main` through a small green PR with a Conventional Commit title.
