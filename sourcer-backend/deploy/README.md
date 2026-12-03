# sourcer deploy

Runs the sourcer service at `https://sourcer.strau.org` on a Verda VM (`CPU.4V.16G`, FIN-01, `135.181.8.215`).

- `Dockerfile`: one image with SpacetimeDB 2.17 (release binaries), the bundled module and the worker. `entrypoint.sh` starts SpacetimeDB, creates the worker identity once, publishes the module with `INGEST_IDENTITIES` set to it, then starts the worker.
- `compose.yml`: that image plus Caddy (TLS from Let's Encrypt). State is in `/opt/sourcer/data` on the VM.
- `Caddyfile`: the only public paths. Everything else returns 404.

| Path | Use |
|---|---|
| `GET /v1/database/sourcer/subscribe` (WebSocket) | live table subscriptions |
| `POST /v1/identity`, `POST /v1/identity/websocket-token` | anonymous browser identity |
| `POST /v1/database/sourcer/call/upload_bom_csv` | queue a run |
| `GET /v1/database/sourcer/route/doc`, `/route/doc-live` | run document |
| `POST /v1/database/sourcer/call/set_settings`, `rescue_lines`, `unrescue_line`, `request_risk_analysis`, `set_finding_status` | dashboard actions |
| `GET /v1/database/sourcer/route/ops` | dashboard snapshot |
| `GET /v1/ping` | health |

Client: `DbConnection.builder().withUri('wss://sourcer.strau.org').withDatabaseName('sourcer')`.

## Deploys

`.github/workflows/sourcer-deploy.yml` runs on every push to `main` that touches `sourcer-backend/**`, on the self-hosted runner `verda-sourcer` (label `sourcer`) on the VM itself. It writes `/opt/sourcer/sourcer.env` (mode 0600) from the repo secret `KEENABLE_API_KEYS`, then runs `docker compose up -d --build --wait`. A code-only change rebuilds in seconds; a cold build takes about 40 s.

- A deploy never deletes data. The module is published without `--delete-data` and without confirming `break-clients`, so SpacetimeDB refuses a schema change that needs a manual migration (changing a column type, for example) and one that drops or renames a table. When that happens the database keeps serving the previous module with all its rows, the worker is not started, the container stays unhealthy and the workflow fails after its wait timeout; the entrypoint logs `PUBLISH FAILED, DATA KEPT`. Fix it by making the change additive (a new table instead of a changed one) and pushing again. To change the schema anyway, a human repeats the `spacetime publish` call from `entrypoint.sh` by hand inside the container and decides what is lost: add `break-clients` to `--yes` to drop removed tables, or `--delete-data=on-conflict` (with `delete-data` in `--yes`) to wipe the database.
- The risk worker (`python -m sourcer risk`, dashboard findings) starts only when the repo secret `VERDA_INFERENCE_API_KEY` is set: an inference API key of a Verda project with at least one model enabled under Inference > Models. Repo variable `VERDA_INFERENCE_MODEL` picks the model; unset, the worker takes the first enabled one of `kimi-k3-1-pro`, `glm-5-4`, `deepseek-4-1-flash-1017`.
- The worker starts only when `KEENABLE_API_KEYS` and `SOURCER_ANCHOR_RESULT_SET` are set; otherwise the database runs and runs stay queued.
- By hand on the VM: `docker compose -f sourcer-backend/deploy/compose.yml up -d --build --wait` from a checkout, and `docker compose -p sourcer logs -f` for logs.
