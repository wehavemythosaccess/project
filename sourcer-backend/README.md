# sourcer-backend

A service that checks where the parts of a BOM can be bought.

- A frontend uploads a BOM as CSV by calling one SpacetimeDB reducer.
- A Python worker picks up the queued run and runs a chain of Keenable SELECT queries (web search, page reading and SQL in one query) for every BOM line.
- The BOM is split into shards, one per Keenable API key, and the shards run in parallel.
- After every stage the worker writes the rows into SpacetimeDB through reducers, so the frontend sees results arrive instead of waiting for an export.
- The database assembles one JSON document per run: identity, verdict, offers with delivery dates, alternatives and price checks for each line.

`CONTRACT.md` is the exact specification (stages, columns, reducers, run document). This file is the short version.

## Data flow

```
 browser                      SpacetimeDB (module/)                    worker (worker/)
 -------                      ---------------------                    ----------------
 upload_bom_csv  ----------->  run (queued), run_request_line
                                       ^                     poll  <---------------+
                                       |                  claim_run  <-------------+
                                       |                                            |
                                       |                     one thread per shard   |
                                       |                       (one per API key)    |
                                       |                                            v
                                       |                              Keenable SELECT (MCP over HTTP)
                                       |                                            |
 subscribe (filter run_id)             |   begin_query, ingest_*, finish_shard      |
 <-- run, shard, query, line_stage, <--+--------------------------------------------+
     bom_line, prelim, offer, verdict,
     alternative, offer_check

 GET /v1/database/<db>/route/doc?run=<id>  ->  run document (JSON), same as assembleRunDoc() in the browser
```

## Quickstart

You need the `spacetime` CLI (2.17) on PATH (or set `SPACETIME_BIN`), Node 20+, Python 3.11+ and curl.
All commands run from `sourcer-backend/`.

```sh
cp .env.example .env                 # fill in KEENABLE_API_KEYS at least
scripts/dev-db.sh                    # 1. local SpacetimeDB on port 3000 (leave it running)
scripts/worker-identity.sh           # 2. create the worker identity (new terminal)
scripts/publish.sh                   # 3. publish the module, allow that identity to write
scripts/generate-bindings.sh           # 4. after a module change: refresh the web app's bindings and copies
scripts/worker.sh                    # 5. start the worker (leave it running, new terminal)
scripts/upload-bom.sh sample-bom.csv # 6. queue a run without a frontend; prints the run id
```

The TypeScript client bindings live only in the web app, `web/lib/sourcer/module_bindings/`, next to copies of `module/src/assemble.ts` and `module/src/pricing.ts`. Refresh all three after every module change with `SPACETIME_BIN=... scripts/generate-bindings.sh` and commit the result; `scripts/generate-bindings.sh --check` reports stale copies.

`upload-bom.sh` calls the same `upload_bom_csv` reducer the frontend calls, with the worker token (`STDB_TOKEN` or the stored one). With the locally installed CLI set `SPACETIME_BIN` to a wrapper that passes `--root-dir`; `dev-db.sh` takes `STDB_PORT` and `STDB_DATA_DIR`, and `SOURCER_STATE_DIR` moves the identity files.

If a run stops half way, start it again with `python -m sourcer run --bom file.csv --run-id <id>` from `worker/`: finished stage queries are reused, only the rest is run (and charged). `SOURCER_MAX_SHARDS` caps the number of shards (default: one per key). Watch the run with `curl "$STDB_URL/v1/database/$STDB_DB/route/doc-live?run=<id>"`, which returns the run document as it stands, or with any SpacetimeDB client subscribed to the tables below.

`worker-identity.sh` stores the identity and token in `~/.config/sourcer/` (override with `SOURCER_STATE_DIR`). `worker.sh` loads the token from there if `STDB_TOKEN` is not set. To publish somewhere other than local, set `STDB_URL` and `STDB_DB` in `.env`; the client uses `VITE_STDB_URL` (WebSocket URL) and `VITE_STDB_DB` from the same file.

## Callers

SpacetimeDB accepts a JWT of any OpenID Connect issuer and hands out anonymous identities itself, so the module decides who may use the database (`module/src/index.ts`, `isUser`). Three variables are stored with the module at publish:

| Variable | Holds | May |
|---|---|---|
| `INGEST_IDENTITIES` | the worker identity | call every reducer |
| `SERVICE_IDENTITIES` | identities of server-side callers without a user (optional) | connect, subscribe, call the reducers that are not reserved for the worker |
| `AUTH_ISSUERS` | OIDC issuers, comma-separated (optional) | the same, for every token of one of these issuers |

With `AUTH_ISSUERS` empty the database is open: anonymous callers count as users. With it set, a connection (WebSocket subscriptions included) or reducer call of anybody else is refused with `not signed in`. For the web app the issuer is the Clerk frontend API URL (`https://<slug>.clerk.accounts.dev`, or the production domain `https://clerk.<domain>`): the `iss` claim of the Clerk session token, which `web/lib/sourcer/auth.ts` sends. SpacetimeDB checks the token's signature and expiry against the issuer's JWKS; the module checks the issuer. The audience is not checked (Clerk session tokens carry none).

A service identity is any SpacetimeDB identity: `curl -X POST $STDB_URL/v1/identity` returns `identity` (goes into `SERVICE_IDENTITIES`) and `token` (the caller's bearer token; `SOURCER_TOKEN` for the web server). The database owner needs one too once `AUTH_ISSUERS` is set, for `spacetime sql` and `spacetime env list`; publishing works without.

The HTTP routes (`/route/doc`, `/route/doc-live`, `/route/ops`, `/route/orders`) are not covered: a handler cannot see its caller. The deployment therefore does not expose them (`deploy/Caddyfile`).

## Frontend integration

Reducer to call (any user may call it, see "Callers"):

```
upload_bom_csv(run_id, bom_name, csv, build_qty, destination)
```

The module parses the CSV (part number column required; quantity, description, reference price and reference designators optional) and queues the run. Use a fresh `run_id`, for example `crypto.randomUUID()`.

Tables to subscribe to, all filtered by `run_id`: `run`, `shard`, `query`, `line_stage`, `bom_line`, `prelim`, `offer`, `verdict`, `alternative`, `offer_check`.

The one snippet needed (after `spacetime generate`). There is no frontend in this folder; the web app in `web/` owns it:

```js
import { DbConnection, tables } from '../web/lib/sourcer/module_bindings/index.ts';

const conn = DbConnection.builder()
  .withUri('ws://127.0.0.1:3000')
  .withDatabaseName('sourcer')
  .onConnect(async () => {
    await conn.reducers.uploadBomCsv({ runId, bomName, csv, buildQty: 10, destination: 'FI' });
    conn.subscriptionBuilder().subscribe([
      tables.run.where((r) => r.runId.eq(runId)),
      tables.shard.where((r) => r.runId.eq(runId)),
      tables.query.where((r) => r.runId.eq(runId)),
      tables.lineStage.where((r) => r.runId.eq(runId)),
      tables.bomLine.where((r) => r.runId.eq(runId)),
      tables.prelim.where((r) => r.runId.eq(runId)),
      tables.offer.where((r) => r.runId.eq(runId)),
      tables.verdict.where((r) => r.runId.eq(runId)),
      tables.alternative.where((r) => r.runId.eq(runId)),
      tables.offerCheck.where((r) => r.runId.eq(runId)),
    ]);
  })
  .build();
```

Register `onInsert` / `onUpdate` / `onDelete` on `conn.db.<table>` to redraw. `line_stage` tells which stage of which line is running, done, failed or stale.

The final JSON: in the browser, call `assembleRunDoc(...)` from `module/src/assemble.ts` on the subscribed rows (the database runs the same function, so the output is identical). Anything else can fetch it over HTTP: `GET <http base>/v1/database/<db>/route/doc?run=<run_id>`. The JSON Schema of the document is in `schema/sourcing-run.schema.json`.

## Stages

One line per stage, from `CONTRACT.md`. Each stage is one SQL template; `S1A`, `S1G`, `S2G`, `S3R`, `S3BR`, `S5P`, `S5X`, `S6R` and `S8R` are intermediate and are stored only as `query` rows.

| Stage | Reads | Web | Ingested into |
|---|---|---|---|
| `S0` | `{{anchor}}` + BOM values | no | `bom_line` |
| `XR` | BOM lines, Verda (no Keenable query, cost 0) | no | none (resolution in the query notes) |
| `S1A` | `{{seed}}`, `{{terms}}` | search | none |
| `S1` | `{{s1a}}` | no | `prelim` |
| `S2` | `{{seed}}`, `{{prelim}}` | no | none |
| `S1G` | `{{generic}}` (inline subquery `XG` over the seed: part number cell plus description) | search + fetch + LLM | none |
| `S2G` | `{{generic}}`, `{{generic_raw}}`, `SOURCER_MAX_GENERIC` | no | none |
| `S3R` | `{{candidates}}` | search + fetch | none |
| `S3` | `{{offers_raw}}`, `{{candidates}}`, `{{transit}}`, build quantity | no | `offer` (stage `S3`) |
| `S4` | `{{offers}}`, `{{seed}}` | no | `verdict` (stage `S4`) |
| `S3BR` | `{{verdict}}` (it selects the lines that are UNAVAILABLE, NO_PRICE or NO_DATA), `{{candidates}}` | search + fetch | none |
| `S3B` | `S3BR` output, same template as `S3` | no | `offer` (stage `S3B`) |
| `S5S` | `{{verdict}}`, `{{prelim}}` | no | none |
| `S5P` | `{{alt_seed}}` | search | none |
| `S5X` | `{{alt_pages}}`, `{{alt_seed}}` | no (LLM) | none |
| `S5` | `{{alt_extract}}`, `{{alt_seed}}` | no (LLM) | `alternative` |
| `S6C` | `{{alternatives}}` | no | none |
| `S6R` | `S6C` output, same template as `S3R` | search + fetch | none |
| `S6` | `S6R` output, same template as `S3` | no | `offer` (stage `S6`) |
| `S6V` | `S6` output, same template as `S4` | no | `verdict` (stage `S6V`) |
| `S8R` | `{{picks}}` (offers behind each line's best answers) | fetch | none |
| `S8` | `{{picks}}`, `{{refresh_raw}}` | no | `offer_check` |
| `T0` | `{{anchor}}` | no | none (transit table, once per shard) |

Before any search, one model call per run (Verda, at most 20 s) resolves the lines: whether a line is a part number or a generic value, the part number as distributors list it plus near variants that must not be matched (`S1A` searches both, drops the variants), and for a generic line a canonical spec such as `4.3kohm 0603 resistor` for `4k3 0603` (handed to `S1G` with the component type). Standard passives given by part number (chip resistors, MLCCs, ferrite beads, chip inductors, LEDs; the model's answer or a fixed rule on the part number series and the description) are commodity: they are searched by their part number as usual but get no lifecycle, so one maker's "obsolete" page does not flag a 10k 0603 resistor. The BOM's part number and kind stay the line's identity; the resolution is in the notes of a zero-cost `XR` query per shard. Without `VERDA_INFERENCE_API_KEY`, or when the call fails or times out, lines are searched as uploaded. Details: `CONTRACT.md`, "Resolve step".

Generic lines (`kind` generic: a value and a package such as "100nF 0402 X7R 16V", no part number) skip `S1A`, `S1`, `S2` and the alternatives branch. Per batch they go through `XG`, `S1G`, `S2G`, which choose up to `SOURCER_MAX_GENERIC` (default 3) part numbers per line; a batch with both kinds of lines merges the two candidate sets in an inline subquery (`XC`). Each generic line then gets a `prelim` row (stage `S1`) from its best chosen part number, so it shows as identified. Generic lines are sourced on LCSC only: `S1G` reads lcsc.com pages and the szlcsc search, the chosen part numbers are priced from lcsc.com pages alone (`S3R` with two LCSC searches per part number and no DigiKey lookup; `S3RA` when the batch has nothing but generic lines) and they get no broker stage. The line's offers are those of all its part numbers; its verdict is the best part number's. A batch without generic lines runs none of these; a batch with only generic lines runs no `S1A`, `S1`, `S2`.

## Failures, resume, lost rows

- A query that fails with something that may pass (no matching message, connection reset, timeout, HTTP 5xx and 429, the rate-limit refusal) is tried again, 4 tries in all (`SOURCER_MAX_ATTEMPTS`, at least 3), after a pause of 5, 10, 20 ... seconds, on another key when one is free. A re-sent query may be charged twice.
- A stage that still fails fails only its batch's lines for that stage. The shard runs everything that can still run on what exists and ends `done` with the failed stages listed in its error. Batches run in parallel, each one start to end (identification, then offers, then alternatives) without waiting for the others. Runs can be cancelled with `cancel_run` (status `cancelled`); the worker claims the newest queued run first, runs `SOURCER_MAX_CONCURRENT_RUNS` (2) at once and cancels queued runs older than `SOURCER_QUEUE_TTL_S` (1800 s). A line that ends without a verdict gets a `NO_DATA` one.
- A raw-offers stage that stops because one of its two branches (search, fetch) had nothing to read is run again one branch at a time, so a line is not left without offers because the other branch was empty.
- When the worker starts, runs left in status `running` by a previous worker process are run again with their stored shards; finished stage queries with identical SQL are reused, so only the rest is run and charged.
- The server notes of every query are read. If per-row searches were skipped or the 2,000-row limit of the LLM functions was hit, a phase-2 stage is run again once for the two halves of the batch; the identification stages (`S1A`, `S1G`) are not run again. What is still lost is written into the query notes. Rows whose extraction timed out on the server (90 s per row) are noted and not run again.

## Several API keys

- `KEENABLE_API_KEYS` (or `KEENABLE_KEYS_FILE`) holds the keys. Each key gets one shard: the BOM lines are split across the keys and every shard runs the whole chain for its lines in its own thread.
- Keys are named by label only: `k0`, `k1`, ... in load order. The label appears in the `shard` and `query` tables and in the run document. A key is never logged, stored in the database or sent to SpacetimeDB.
- Limits apply per key: `KEENABLE_MAX_PARALLEL_PER_KEY` queries at once (default 8) and at least `KEENABLE_MIN_START_GAP_S` seconds between two query starts on one key (default 0.5; with 5 keys about 10 starts per second in total). More keys means more parallelism, not a higher limit per key.
- Result sets are readable from any key, so a shard may read another shard's output (the transit table and merges rely on this).

## Cost

Keenable charges 0.10 USD per successful query. Every page that is read back from a large result set is a query too (offers pages of 25 rows were needed in the live test). A 6-line BOM measured about 25 queries, so roughly 2.50 USD; a 3-line BOM with one shard per line took 54 queries (5.40 USD) because every shard runs the whole chain, and a stage that lost rows is run again for halves of its batch. Treat that as a rough guide: the count grows with the number of lines (batches of `SOURCER_BATCH_LINES`), with one set of queries per shard, and with retries. An abandoned query (client timeout) is still charged. The run's cost so far is in `run.cost_usd` and per shard and query.

## Part chat

The schematic page's part chat goes through this service, so the web app needs no Verda key. The web server queues one turn per question with `POST /route/web/part-chat` and polls `GET /route/web/part-chat` for the answer; `python -m sourcer chat` (started next to the risk worker when `VERDA_INFERENCE_API_KEY` is set) answers the queued turns with the risk worker's model. The turns are in the private table `part_chat_turn` and are deleted after 24 h. Details: `CONTRACT.md`, "Part chat".

## Known limits

- Standard-distributor coverage is mostly DigiKey, because other distributor sites block the page reader. Offers from other sellers are mostly seen through search results and aggregators.
- Delivery dates use one transit profile: the Germany figures are applied to every EU destination. They include no customs time, no duty and no VAT.
- Drop-in tags other than `drop_in` (`drop_in_check`, `not_drop_in`, `unverified`) need an engineer's check. A `drop_in` tag is the model's reading of public pages, not a verified qualification.
- Broker data is unverified. Stock and prices from brokers and marketplaces are what a page says.
- Generic lines: the part numbers are the best matches the search found for the value and package, not a qualified choice; their offers are what the pages say.
- There are no automated tests for this service.

## Layout

`module/` SpacetimeDB module (tables, reducers, `assemble.ts`), `worker/sourcer/` Python worker (stdlib only; `part_chat.py` answers the part chat), `schema/` JSON Schema of the run document, `scripts/` run scripts, `.env.example` all settings.
