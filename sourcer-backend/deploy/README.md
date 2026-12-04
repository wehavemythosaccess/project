# sourcer deploy

Runs the sourcer service at `https://sourcer.strau.org` on a Verda VM (`CPU.4V.16G`, FIN-01, `135.181.8.215`).

- `Dockerfile`: one image with SpacetimeDB 2.17 (release binaries), the bundled module and the worker. `entrypoint.sh` starts SpacetimeDB, creates the worker identity once, publishes the module with `INGEST_IDENTITIES` set to it, then starts the worker.
- `compose.yml`: that image plus Caddy (TLS from Let's Encrypt). State is in `/opt/sourcer/data` on the VM.
- `Caddyfile`: the only public paths. Everything else returns 404.

| Path | Use |
|---|---|
| `GET /v1/database/sourcer/subscribe` (WebSocket) | live table subscriptions |
| `POST /v1/identity`, `POST /v1/identity/websocket-token` | new identity (refused by the module once `AUTH_ISSUERS` is set, unless listed in `SERVICE_IDENTITIES`); WebSocket token of a signed-in user |
| `POST /v1/database/sourcer/call/upload_bom_csv` | queue a run |
| `POST /v1/database/sourcer/call/request_risk_analysis`, `set_finding_status` | dashboard actions |
| `POST /v1/database/sourcer/call/cancel_run` | stop a sourcing run |
| `POST /v1/database/sourcer/route/creem-webhook` | Creem events |
| `GET`, `POST /v1/database/sourcer/route/mcp`, `/route/agent/*` | ordering MCP server; the module checks the caller |
| `GET`, `POST /v1/database/sourcer/route/web/*` | the web server's reads and writes of runs, orders, settings and rescues (shared `SOURCER_MCP_SECRET`) |
| `GET /v1/database/sourcer/route/oauth-protected-resource` | where agents sign in |
| `GET /v1/ping` | health |

Client: `DbConnection.builder().withUri('wss://sourcer.strau.org').withDatabaseName('sourcer').withToken(clerkSessionToken)`.

The read routes (`/route/doc`, `/route/doc-live`, `/route/ops`, `/route/orders`) are not public, because an HTTP handler cannot see its caller; inside the docker network they still answer on `http://sourcer:3000`.

## Callers

Who may connect and call is decided by the module: `../README.md`, "Callers". The deploy takes two repository variables (Settings > Secrets and variables > Actions > Variables) and stores them with the module on every publish:

- `SOURCER_AUTH_ISSUERS`: the Clerk frontend API URL of the web app, for example `https://<slug>.clerk.accounts.dev`. Unset, the database accepts anonymous callers and the container log says so.
- `SOURCER_SERVICE_IDENTITIES`: identities of server-side callers, for example the one whose token is `SOURCER_TOKEN` on Vercel.

## Deploys

`.github/workflows/sourcer-deploy.yml` runs on every push to `main` that touches `sourcer-backend/**`, on the self-hosted runner `verda-sourcer` (label `sourcer`) on the VM itself. It writes `/opt/sourcer/sourcer.env` (mode 0600) from the repo secret `KEENABLE_API_KEYS`, then runs `docker compose up -d --build --wait`. A code-only change rebuilds in seconds; a cold build takes about 40 s.

- A deploy never deletes data: the module is published without `--delete-data`. See "Schema changes" below for what a deploy can and cannot change.
- The risk worker (`python -m sourcer risk`, dashboard findings) starts only when the repo secret `VERDA_INFERENCE_API_KEY` is set: an inference API key of a Verda project with at least one model enabled under Inference > Models. Repo variable `VERDA_INFERENCE_MODEL` picks the model; unset, the worker takes the first enabled one of `deepseek-4-1-flash-1017`, `glm-5-4`, `kimi-k3-1-pro`.
- The worker starts only when `KEENABLE_API_KEYS` and `SOURCER_ANCHOR_RESULT_SET` are set; otherwise the database runs and runs stay queued.
- The sourcing worker reads the same `VERDA_INFERENCE_API_KEY` (both processes run in the one container, whose environment comes from `/opt/sourcer/sourcer.env`) for its resolve step: one model call per run before the searches. Without the secret, runs are searched as uploaded. `SOURCER_RESOLVE=0` in `compose.yml` turns the step off.
- The recorded demo dataset (`demo/`, `worker/sourcer/demo.py`) is not loaded unless `SOURCER_DEMO=1` is set: `entrypoint.sh` defaults it to `0` in this deploy.
- By hand on the VM: `docker compose -f sourcer-backend/deploy/compose.yml up -d --build --wait` from a checkout, and `docker compose -p sourcer logs -f` for logs.

## Schema changes

SpacetimeDB migrates the schema of a running database on every publish ([automatic migrations](https://spacetimedb.com/docs/databases/automatic-migrations)). It has no migration for changing a column in place; the supported way is to add, not alter ([incremental migrations](https://spacetimedb.com/docs/databases/incremental-migrations)).

| Change in `module/src` | Deploy |
|---|---|
| new table, new index, new reducer | goes through |
| new column at the end of a table with a default, e.g. `note: t.string().default('')` or `eta: t.option(t.string()).default(undefined)` | goes through, existing rows get the default |
| changed or removed reducer, removed table that has no rows | goes through, connected clients are disconnected and reconnect |
| column type changed, column removed, renamed or moved, column added without a default or not at the end | refused |
| removed or renamed table that has rows | refused |

To change what a column holds, add a new column at the end with a default, write both for a while, and stop reading the old one; it stays in the table. To restructure a table, add a table `<name>_v2`, read from it first and fall back to the old table, as the incremental migrations page describes. To remove a table, delete its rows with a reducer first.

When a publish is refused, the database keeps serving the previous module with all its rows, the worker is not started, the container stays unhealthy and the workflow fails after its wait timeout; the entrypoint logs `PUBLISH FAILED, DATA KEPT`. Fix the module as above and push again.
