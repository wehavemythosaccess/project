# sourcer-backend: contract between its parts

`sourcer-backend` is a separate service. It takes a BOM, runs a chain of Keenable SELECT
queries across several API keys in parallel, and streams every stage's rows into
SpacetimeDB the moment they arrive. The frontend subscribes to the database; there is no
export step.

```
frontend ──request_run──▶ SpacetimeDB module (module/) ◀──subscribe── frontend
                                 ▲  reducers over HTTP
                         worker (worker/sourcer/, Python stdlib only)
                                 │  MCP over HTTP, one session per query
                         Keenable SELECT (select.keenable.ai/mcp), N API keys
```

A stage whose template file does not exist is skipped with a warning (and so are the stages that read its output). A run that was interrupted or failed can be resumed with `python -m sourcer run --bom FILE --run-id ID` (same BOM, same keys, same `SOURCER_MAX_SHARDS`): `create_run` accepts the existing run, and a stage query that finished earlier with identical SQL is not run again, its result set id is reused. Queries that read rows back (`XV`, only when a verdict stage was reused) are run again. Resume by the service: when `serve` starts, every run still in status `running` (its worker process is gone, for example after a deploy) is run again with the shards stored for it, the lines from `run_request_line` (or from `bom_line` for a run made by the CLI); shards that are `done` are skipped, `failed` ones are run again (their failed stages are tried again), and finished stage queries are reused as above. A run whose lines or shards cannot be read is finished as `partial`. No module change is involved.

Failures: a query is tried up to `SOURCER_MAX_ATTEMPTS` times (default 4, at least 3). Retried: a response without a matching message, connection reset or timeout, HTTP 429 and 5xx, an error result that names a transient condition, and the rate-limit refusal (HTTP 200, `isError`, text with "reached the rate limit"). The pause between tries is 5, 10, 20 ... seconds (20, 40, 80 ... after a rate limit), at most 90, with a random spread; when another key has a free slot the next try goes to that key after 2 seconds instead. A re-sent query may be charged twice. A stage that still fails fails only the lines of its batch for that stage (`fail_query` marks their `line_stage`); the shard goes on with every stage that can still run on what exists (broker stage failed: verdict, alternatives and re-read run on the standard offers; prelim failed: candidates are the BOM part numbers and no alternatives are searched), and is finished as `done` with the list of failed stages in its error (its lines without a verdict get `NO_DATA`). The batches of a shard run in parallel, each one start to end without waiting for the others: identification (`S1A`, `S1`, `S2`, `S1G`, `S2G`), then offers and verdicts, then alternatives. The raw-offers templates (`s3_offers_raw.sql`, `s3b_broker_raw.sql`) have two branches (search, fetch); the server runs each branch as a pass of its own and stops with "produced 0 rows" when one of them has no input. A raw stage that fails that way is run again one branch at a time (stages `S3RA`, `S3RB`, `S3BRA`, `S3BRB`, `S6RA`, `S6RB`: the same template with one branch cut out at its `BRANCH-x-START` / `BRANCH-x-END` markers, `stages.single_branch`), each of which may be empty, and the non-empty results are used as their union; if nothing is left, the stages that read them are skipped and the lines end with `NO_DATA`. Every line ends with a verdict: a line with no `S4` verdict row when its shard finishes gets a `NO_DATA` one, written without a Keenable query (query stage `S4`, batch 9000000, cost 0, the reason in the query notes).

Silent losses: the server notes of every query are read. A stage of phase 2 or later that searches, fetches or extracts per row (`S3R`, `S3BR`, `S5P`, `S5X`, `S6R`, `S8R`) whose notes report skipped per-row searches or the 2,000-row limit of the LLM functions is run again once for the two halves of its lines, every input restricted to the half (the halves are not split again); the halves' result sets are used as their union (batch numbers `batch + 100000 * (c - 1)`, `c` = 2, 3). The identification stages `S1A` and `S1G` are never run again: their lossy result stands, with the loss in the notes. If a half fails for good the first result stands. What was dropped is added to the query notes as a note starting `sourcer: dropped:` (also for a single line, for skipped per-row fetches, which are mostly dead URLs, and for rows whose extraction timed out on the server after 90 s; neither is run again). Result set paging: every page is a charged query, so `fetch_all(result_set_id, order_by, page, total_rows)` stops at `total_rows` and keeps the page size that worked last. A SEM_* stage whose input is empty makes the server answer "produced 0 rows"; for `S6R` the worker treats that as "no offers for the alternatives" and skips `S6` and `S6V`.

No tests are written for this service. Python is stdlib only (3.11+). No secrets in the
repo: keys and tokens come from the environment.

## Layout and ownership

| Path | Content |
|---|---|
| `module/` | SpacetimeDB 2.17 TypeScript module: tables, reducers, `assemble.ts` |
| `worker/sourcer/keenable.py`, `keys.py`, `pool.py` | Keenable client, key loading, per-key concurrency |
| `worker/sourcer/stages.py`, `worker/sourcer/sql/*.sql` | stage registry and SQL templates |
| `worker/sourcer/stdb.py`, `mappers.py` | reducer calls and row mapping |
| `worker/sourcer/pipeline.py`, `service.py`, `__main__.py`, `config.py` | chain per shard, run queue loop, CLI |
| `worker/sourcer/alternatives.py` | alternatives on request: phase 3 only, for lines of a finished run |
| `schema/` | JSON Schema of the run document |
| `module/src/agent.ts`, `agent_tables.ts`, `sha256.ts` | ordering MCP server for agents (see "Ordering MCP") |
| `README.md`, `.env.example`, `scripts/` | how to run it |

`worker/sourcer/_ksel_reference.py` is the proven prototype client, kept only as reference
for `keenable.py`; delete it when `keenable.py` exists.

## Environment

| Variable | Meaning | Default |
|---|---|---|
| `KEENABLE_API_KEYS` | comma-separated keys | – |
| `KEENABLE_KEYS_FILE` | file with one key per line (used if the variable above is unset) | – |
| `KEENABLE_MAX_PARALLEL_PER_KEY` | queries at once per key | `8` |
| `KEENABLE_MIN_START_GAP_S` | seconds between two query starts on one key (5 keys: about 10 starts per second) | `0.5` |
| `KEENABLE_TIMEOUT_S` | client timeout per query (an abandoned query is still charged) | `600` |
| `STDB_URL` | SpacetimeDB base URL | `http://127.0.0.1:3000` |
| `STDB_DB` | database name | `sourcer` |
| `STDB_TOKEN` | bearer token of the worker identity | – |
| `SOURCER_BUILD_QTY` | boards to build (need = qty_per_board × this) | `10` |
| `SOURCER_DESTINATION` | ISO country of delivery | `FI` |
| `SOURCER_BATCH_LINES` | BOM lines per batch query of phase 2 (offers, verdicts, alternatives; a batch of 15 can bring `S5P` close to the 2,000-row limit of the LLM functions) | `5` |
| `SOURCER_IDENT_BATCH_LINES` | BOM lines per identification batch (`S1A`, `S1`, `S2`, `S1G`, `S2G`); each batch is cut into identification batches of one kind of line, which run in parallel before that batch looks up offers | `2` |
| `SOURCER_MAX_CONCURRENT_RUNS` | runs worked on at once; the newest queued run is claimed first | `2` |
| `SOURCER_QUEUE_TTL_S` | queued runs older than this are cancelled (note `expired in queue`) | `1800` |
| `SOURCER_MAX_GENERIC` | part numbers chosen per generic line (`S2G`) | `3` |
| `SOURCER_MAX_ATTEMPTS` | tries per query, first try included (at least 3) | `4` |
| `SOURCER_MAX_SHARDS` | upper bound of shards per run (0: one shard per key) | `0` |
| `SOURCER_CACHE_TTL_S` | a line sourced at most this long ago is replayed from the line cache (0: cache off) | `86400` |
| `SOURCER_CACHE_REPLAY_GAP_S` | seconds between two replayed lines; the pauses of one run add up to at most 20 s | `0.25` |
| `SOURCER_RESOLVE` | `0`: no resolve step, lines are searched as uploaded (see "Resolve step") | on |
| `SOURCER_RESOLVE_TIMEOUT_S` | the resolve step waits at most this long for the model, then the lines it has no answer for are searched as uploaded | `20` |
| `SOURCER_RESOLVE_REASONING_EFFORT` | `reasoning_effort` sent with the resolve call | the model's default |
| `VERDA_INFERENCE_API_KEY`, `VERDA_INFERENCE_MODEL`, `VERDA_INFERENCE_BASE_URL` | Verda inference for the resolve step, the same variables as the risk worker ("Dashboard"); without the key there is no resolve step | – |

A key is never logged, stored or sent to SpacetimeDB. Keys are referred to by label
`k0`, `k1`, … in load order.

## Stages

Every stage is one SQL template. A template reads earlier result sets through
placeholders `{{name}}` and scalar parameters through `{{param:name}}`. Result set ids
change on every run, so the worker passes the ids returned by earlier responses.

| Stage | Template | Reads | Web | Ingested into |
|---|---|---|---|---|
| `S0` | `s0_seed.sql` | `{{anchor}}` (any existing result set, for the one-row cross join) + `{{param:values}}` | no | `bom_line` |
| `XR` | no Keenable query: the resolve step (Verda), one record per shard, cost 0 | the BOM lines | no | – (resolution in the query notes, see "Resolve step") |
| `S1A` | `s1a_prelim_pages.sql` | `{{seed}}`, `{{terms}}` (inline table: `line_id`, `term`, `excl`; the BOM string of each line plus the resolved spellings, and the excluded variants) | search | – |
| `S1` | `s1_prelim.sql` | `{{s1a}}`, `{{commodity}}` (inline table: `line_id` of the commodity passive lines, see Resolve step) | no | `prelim` |
| `S2` | `s2_candidates.sql` | `{{seed}}`, `{{prelim}}` | no | – |
| `XG` | inline subquery (no query of its own) | `{{seed}}` | no | – (`{{generic}}`: `line_id`, `spec` = the resolved canonical spec, else part number cell plus description, `qty_per_board`, `ctype` = resolved component type or `''`, for the generic lines of the batch) |
| `S1G` | `s1g_generic_raw.sql` | `{{generic}}` | search + fetch + LLM | – |
| `S2G` | `s2g_generic_candidates.sql` | `{{generic}}`, `{{generic_raw}}`, `{{param:max_generic}}` | no | – |
| `S1Q` | `s1q_spec_raw.sql` | `{{spec}}` | search + LLM | – |
| `S2Q` | `s2q_spec_candidates.sql` | `{{spec}}`, `{{spec_raw}}`, `{{param:max_generic}}` | no | – |
| `XC` | inline subquery (explicit casts, no query of its own) | S2 and S2G output | no | – (the phase-2 batch's candidates when it has both kinds of lines) |
| `S3R` | `s3_offers_raw.sql` | `{{candidates}}` | search + fetch | – |
| `S3` | `s3_offers_norm.sql` | `{{offers_raw}}`, `{{candidates}}`, `{{transit}}`, `{{param:build_qty}}` | no | `offer` (stage `S3`) |
| `S4` | `s4_verdict.sql` | `{{offers}}`, `{{seed}}` | no | `verdict` (stage `S4`) |
| `S3BR` | `s3b_broker_raw.sql` | `{{verdict}}` (it selects the original lines that are UNAVAILABLE, NO_PRICE or NO_DATA), `{{candidates}}` | search + fetch | – |
| `S3B` | `s3_offers_norm.sql` again | `{{offers_raw}}` = S3BR output | no | `offer` (stage `S3B`) |
| `S5S` | `s5_alt_seed.sql` | `{{verdict}}`, `{{prelim}}`, `{{param:build_qty}}`, `{{param:alt_scope}}` (`flagged` in a run, `all` for alternatives on request) | no | – |
| `S5P` | `s5_alt_pages.sql` | `{{alt_seed}}` | search | – |
| `S5X` | `s5_alt_extract.sql` | `{{alt_pages}}` (the side result set the server stores for S5P, named in its notes as "Per-row search pages saved as result set rXXXX", not S5P's own id), `{{alt_seed}}` | no (LLM) | – |
| `S5` | `s5_alt_tag.sql` | `{{alt_extract}}`, `{{alt_seed}}` | no (LLM) | `alternative` |
| `S6C` | `s6_alt_candidates.sql` | `{{alternatives}}` | no | – |
| `S6R` | `s3_offers_raw.sql` again | `{{candidates}}` = S6C output | search + fetch | – |
| `S6` | `s3_offers_norm.sql` again | S6R output | no | `offer` (stage `S6`) |
| `S6V` | `s4_verdict.sql` again | S6 output | no | `verdict` (stage `S6V`) |
| `S8R` | `s8r_refresh_raw.sql` | `{{picks}}` (offers behind each line's best answers; a subquery the worker writes into the SQL over the merged offer and verdict sets) | fetch | – |
| `S8` | `s8_refresh.sql` | `{{picks}}`, `{{refresh_raw}}` (S8R output) | no | `offer_check` |
| `T0` | `t0_transit.sql` | `{{anchor}}`, `{{param:destination}}` | no | – (the transit table for the run's destination, once per shard) |

`S1A`, `S1G`, `S2G`, `S3R`, `S3BR`, `S5P`, `S5X`, `S6R`, `S8R` are intermediate: their queries are recorded in
the `query` table (stage name as above) but their rows are not ingested.

Generic lines (`kind` = `generic`) go per batch through `XG`, `S1G` and `S2G` instead of `S1A`, `S1`, `S2` (a batch with only generic lines runs none of those three; a batch without generic lines runs none of the three generic queries and no merge). Identification batches (`SOURCER_IDENT_BATCH_LINES`) hold one kind of line each; a phase-2 batch reads the union of its identification batches' seeds, prelims and candidates as inline subqueries (`XC` when both kinds are in it). From there a generic line is like any other: its candidates (role `generic_match`, `mpn` = the spec, `search_mpn` = a chosen part number, up to `SOURCER_MAX_GENERIC` per line) are priced by `S3R`/`S3` (an offer is kept only when its offered part number matches the `search_mpn` of its own candidate, so several `search_mpn` under one `line_id` do not mix), `S4` keeps one verdict row per generic line (the best part number's: OK, PRICE_CRAZY, NO_PRICE, UNAVAILABLE, NO_DATA in that order, then the lowest extended price; its `mpn` is that part number) and the offers of all chosen part numbers stay under the line. Generic lines are sourced on LCSC only: `S1G` keeps lcsc.com search pages and the szlcsc search page, `S3R` searches a `generic_match` candidate with two LCSC phrasings, keeps only lcsc.com pages and leaves it out of the DigiKey branch (a batch whose candidates are all generic matches runs `S3RA`, the search branch alone), and `S3BR` does not run for them. `S8R`/`S8` re-read the picks as usual. The alternatives branch (`S5S` ... `S6V`) skips generic lines (it selects role `original` and joins the prelim, which a generic line does not have). After `S2G` a pure-SQL query (stage `S1`, batch `8000000 + identification batch`) ingests one `prelim` row per generic line from its best `S2G` candidate: `orderable_mpn` = the chosen part number, `manufacturer`, `package`, `function` (the product description, else the spec), `lifecycle` null.

Spec lines are the part chat's searches (web app, KiCad window, issue #96). They are uploaded as `kind` = `generic` with a `description` that starts with `spec:` followed by JSON `{"queries": [...], "words": [...]}`: up to 3 search phrases and up to 12 lower-case tokens without spaces that a matching product shows (value forms, package code, ratings). Only the worker reads this (`pipeline.spec_of`; the line's route is `spec` whatever the resolve step says), so the module, uploads, the agent and the line cache treat them as generic lines. A spec line goes through `S1Q` and `S2Q` instead of `XG`, `S1G`, `S2G`: `{{spec}}` is the batch's seed joined to a `VALUES` list of the phrases and words (Keenable refuses a query that reads from no result set). `S1Q` runs each phrase as `site:digikey.com <phrase>`, keeps DigiKey product pages (`/products/detail/`) and product highlight pages (`/product-highlight/`, a family table; for ICs the search returns mostly these), at most 6 per line, product pages first, then those showing the most words, and extracts their products from the first 8,000 characters without link targets; `S2Q` keeps products with a part number and ranks them: evaluation boards, kits and modules last (unless the spec names one), then by how many words their own description and parameters show (else their page's; a word starting with a digit matches only where no digit or dot precedes it), stock, then price, at most `SOURCER_MAX_GENERIC` per line, role `spec_match`. Its candidates join the `mpn` candidates of the batch, so `S3R` prices them with all its phrasings and its DigiKey branch (not LCSC only like `generic_match`); `S4` keeps one verdict row per spec line, as for generic lines; the prelim row comes from the best `S2Q` candidate by the same query as for generic lines. Alternatives and the broker branch (`S3BR` reads role `original`) skip spec lines.

### Resolve step (`resolve.py`, query stage `XR`)

Before the shards start (`pipeline.run`), the lines of the shards (not the cached ones) are sent to Verda inference in one JSON-mode chat completion per 40 lines, all chunks at once, `temperature` 0, at most `SOURCER_RESOLVE_TIMEOUT_S` (20 s) in all. Input per line: the part number cell and the description. The answer per line is checked in Python and kept only when the model says `confidence: high`:

- `kind` `mpn`: `terms`, the part number as distributors list it plus other spellings (at most 2, each sharing a run of 5 characters with a digit with the BOM string; one that is part of the BOM string would only widen the page filter and is dropped), and `exclude`, near variants that must not be matched (at most 4, as dotless upper-case keys; one that is part of the BOM string or a term, or only a packaging form of it, a `T` inserted or `R`/`T` swapped at the end, is dropped). `S1A` searches every term with the 4 phrases (the key of each row is the key of its term, so a page is kept when it names any of them) and drops pages whose url or title contains an excluded key; `S1` drops pages whose extracted part number is an excluded key. `commodity: true` when the part is a standard generic passive (fixed resistor, MLCC, ferrite bead, chip inductor, indicator LED) that any maker's part of the same value, package and rating replaces.
- `kind` `generic`: a canonical spec built from the type, the value in base units, the package and dielectric, voltage, tolerance and power, in the form the `S1G` regexes read: `4.3kohm 0603 resistor`, `180mohm 0805 resistor`, `100pF 0603 capacitor`, `100nF 0402 X7R 16V capacitor`, `red 0603 LED`. It replaces the part number cell plus description in `{{generic}}`, and `ctype` (the type) replaces S1G's guess of the kind, which defaults to resistor.
- The line is routed by the resolved kind (`mpn` lines through `S1A`/`S1`/`S2`, `generic` lines through `XG`/`S1G`/`S2G`). `bom_line.mpn` and `bom_line.kind` stay as uploaded, as does everything in the run document, so the line cache key (`kind|mpn|need|destination`) is the same as before and a cached line is replayed without a model call.
- Commodity passives: an `mpn` line is commodity when the model says so (`commodity: true`, kept even when it brings no terms) or when `commodity_rule` matches: the part number is in a known resistor, MLCC, ferrite bead or chip inductor series (Yageo RC/CC, Vishay CRCW/TNPW, Panasonic ERJ/ERA/ECJ, Stackpole RMCF/RNCP, KOA RK73, Bourns CR, TE CRG, UniOhm, Samsung CL/RC, Murata GRM/GCM/BLM/LQG, KEMET C..C, TDK C/CGA/MPZ, Taiyo Yuden, AVX, Wurth), or the description is a distributor-style one such as `RES 10K OHM 1% 1/10W 0603` or `CAP CER 100NF 50V X7R 0603`; a line that names an array, network, potentiometer, trimmer, thermistor, varistor, fuse, electrolytic, tantalum or polymer part is never commodity. It is still searched by its part number, but `S1` writes `lifecycle` null for it (`{{commodity}}`), so a maker's obsolete or NRND notice neither flags the line, nor starts the alternatives branch for it (`S5S`), nor reaches the risk analysis. The rule is a pure function of the line, so a resumed run renders the same `S1` SQL.

Each shard gets one `query` row with stage `XR`, batch 0, cost 0, `n_queries` 0 (no Keenable query; the web app does not show `X` stages as steps). Its notes are `sourcer resolve: <summary>` (model, lines resolved, time, the reason when it fell back) and one `sourcer resolve: {"line_id":…,"bom":…,"kind":…,"terms"|"spec":…}` per resolved line. A resumed run takes the resolution from these notes instead of asking again, so its queries keep their SQL and are reused. Without `VERDA_INFERENCE_API_KEY`, with `SOURCER_RESOLVE=0`, on a Verda error, a timeout or unparseable output, the lines concerned are searched exactly as uploaded; the step never fails a run.

Rules every template follows (proven on the live service):

- Per-row `WEB_SEARCH` returns at most 10 pages per input row and has no `query` column:
  fan out to one row per (line, phrase) by cross-joining a `VALUES` list of phrases.
- Per-row `WEB_FETCH` takes exactly one URL expression per row.
- Filter pages by the normalised MPN in url/title with exact SQL before any `SEM_*` call.
  Normalisation: `regexp_replace(upper(x), '[^A-Z0-9.]', '', 'g')` (the dot is kept).
- Extracted field names never equal a carried column (`mpn`, `line_id`, `url`); use `AS o`.
- Explicit `CAST` in every `UNION ALL` branch.
- `SEM_*` calls only in the outermost SELECT or in subqueries nested in FROM, never
  inside a join, a CTE, a WHERE subquery or a set operation. Extract first, join after.
- Any key can read any other key's result sets, so seed, shard outputs and merges may
  live on different keys.
- Breadth over accuracy: do not drop uncertain rows. Add a value to the `flags` list.
  The only hard filter is "row is about a different part number".

### Canonical output columns

These names are the interface between the SQL templates and `mappers.py`.
Extra columns are allowed; `mappers.py` keeps them verbatim in `extra_json`.

`S0` → `line_id` BIGINT, `mpn`, `qty_per_board` BIGINT, `description`, `ref_price_usd` DOUBLE (nullable), `kind` (`mpn` | `generic`).

`S1` → `line_id`, `bom_mpn`, `orderable_mpn`, `manufacturer`, `package`, `function`,
`lifecycle` (`ACTIVE` | `NRND` | `LAST_TIME_BUY` | `OBSOLETE` | NULL), `lifecycle_sources`
LIST<STRUCT(u, raw, ev)>, `n_pages`, `median_usd_unit_price`, `datasheet_url`, `product_url`.

`S2`, `S2G`, `S6C` (candidates) → `line_id`, `mpn` (BOM part; the spec text for a generic line), `search_mpn` (what to search and
match), `role` (`original` | `alternative` | `generic_match`), `drop_in` (NULL for originals, `unverified` for generic matches),
`qty_per_board`, and for `S2` / `S2G` `maker`, `package`, `pins`, `body_mm`, `function`, `lifecycle`, `lifecycle_any` (typed NULL pins, body_mm, lifecycle and lifecycle_any for `S2G`).

`S3R`, `S3BR`, `S6R` (raw offers, one row per offer on a page) → `line_id`, `search_mpn`,
`role`, `src` (`search` | `digikey_fetch` | `broker_search` | `aggregator_fetch`), `url`,
`domain`, `distributor`, `offered_mpn`, `supplier_pn` (the seller's own order code or SKU, not the manufacturer part number; NULL if none), `stock` (as written), `moq`, `price_breaks`
(`qty=price;qty=price`), `currency`, `packaging`, `dispatch_days`, `factory_lead_weeks`,
`next_incoming_date` (YYYY-MM-DD), `next_incoming_qty`, `ships_from` (ISO alpha-2),
`date_code`, `condition`, `warranty_claim`, `buy_url`, `stock_evidence` LIST<VARCHAR>,
`price_breaks_evidence` LIST<VARCHAR>, and optionally `order_multiple` (the seller sells only multiples of
this quantity: reel, tray, tube or a stated multiple; NULL if the page states none) and `full_reel_qty` (pieces
on one full reel when the offer is sold as full reels only; NULL otherwise).

`S3`, `S3B`, `S6` (normalised offers, the rows the frontend sees) → every raw column plus:
`seller_class` (`standard` | `standard_via_aggregator` | `broker` | `marketplace` | `unknown`),
`dist_key` (canonical seller name), `stock_n` BIGINT, `need_qty`, `order_qty` (the quantity that would be
bought for `need_qty`, see `s3_offers_norm.sql`), `order_multiple`, `full_reel_qty` (both nullable),
`breaks` LIST<STRUCT(q BIGINT, p DOUBLE)>, `unit_price_at_need` DOUBLE, `lead_weeks`,
`search_url` (constructed search URL on the seller's site, when known),
`eta_basis` (`in_stock` | `incoming_stock` | `factory_lead_time` | `unknown`),
`eta_earliest` DATE, `eta_latest` DATE, `dispatch_days_used`, `transit_days_used`,
`outside_eu` BOOLEAN, `shipping_basis` (text: which rule, which numbers are from the page),
`flags` LIST<VARCHAR> (for example `non_usd`, `placeholder_stock`, `price_zero`,
`stale_incoming_date`, `over_need` (order_qty above need_qty: MOQ, order multiple or a cheaper larger break),
`variant_suffix`, `aggregator_prose`, `no_evidence`).
Buy quantity: `order_qty` starts at the largest of `need_qty`, `moq` (unknown: 1) and the smallest break, rounded
up to `order_multiple` (else `full_reel_qty`, else 1); a larger break (rounded up the same way, not above a known
stock) replaces it when `order_qty × unit_price_at_need` is lower or equal. `eta_basis` `in_stock` needs
`stock_n >= order_qty`.

`S4`, `S6V` → `line_id`, `role`, `mpn` (= `search_mpn`; for a generic line the best chosen part number), `verdict`
(`OK` | `UNAVAILABLE` | `PRICE_CRAZY` | `NO_DATA`; UNAVAILABLE = no authorised offer with `stock_n >= order_qty`;
the best authorised offer is the one with the lowest `order_qty × unit_price_at_need`), `need_qty`, `total_auth_stock`,
`best_auth_dist`, `best_auth_mpn`, `best_auth_unit_usd`, `best_auth_ext_usd`,
`best_auth_url`, `ref_price`, `price_ratio`, `auth_lead_weeks_min`, `max_broker_stock`,
`min_broker_usd`, `n_offers`, `eta_standard_earliest` DATE, `eta_overall_earliest` DATE,
`eta_standard_url`, `eta_overall_url`.

`S5` → `line_id`, `mpn`, `search_mpn` (the alternative), `role` = `alternative`,
`alt_manufacturer`, `drop_in` (`drop_in` | `drop_in_check` | `not_drop_in` | `unverified`),
`tag_basis`, `diff_class`, `pkg_match`, `alt_pkg`, `orderable`, `relations`, `compat`,
`diffs`, `n_pages`, `n_hosts`, `evidence` LIST<VARCHAR>, `urls` LIST<VARCHAR>.

`S8` → `line_id`, `search_mpn`, `role`, `url`, `distributor`, `check_status`
(`confirmed` | `changed` | `unreadable`), `prev_stock_n`, `fresh_stock_n`,
`prev_unit_price`, `fresh_unit_price`, `fresh_evidence` LIST<VARCHAR>.

`T0` (transit table) → `seller_pattern` (regex on lower-case seller, or NULL), `origin`
(ISO alpha-2 group key, or NULL), `dispatch_days`, `transit_days`, `customs_days`, `sourced` BOOLEAN,
`note`. Computed for the run's `destination` (`{{param:destination}}`, two letters, else `DE`): transit from a
matrix of the seller's zone (DigiKey, Mouser, TME, DiGi Electronics, Win Source, else the origin's region EU / US /
Asia / unknown) and the destination region (EU, rest of Europe, North America, Asia, rest of the world), at most 2
days inside one country; customs 0 inside one customs zone (the EU, or one country) and for DigiKey and Mouser into
the EU, 1 for DigiKey and Mouser elsewhere, else 2. Duty and VAT are not modelled. `S3` / `S3B` / `S6` add the
customs days to the transit, so `transit_days_used` (and `delivery.transit_days`) includes them; `shipping_basis`
says how many.

## Python interfaces

```python
# keys.py
@dataclass(frozen=True)
class KeyRef: label: str; secret: str          # __repr__ never shows secret
def load_keys() -> list[KeyRef]                 # from KEENABLE_API_KEYS or KEENABLE_KEYS_FILE

# keenable.py
@dataclass
class SelectResult:
    result_set_id: str; total_rows: int | None; columns: list[str]
    rows: list[dict] | None        # None when the server returned only a preview
    preview_only: bool; notes: list[str]; duration_ms: int
    degraded: bool; skipped: int   # notes say some searches, fetches or extractions were skipped
    side_result_sets: list[str]    # ids named in notes ("... saved as result set rXXXX")
class KeenableError(Exception): status: int | None; retryable: bool; rate_limited: bool; message: str
def drops(notes: list[str]) -> Drops    # lost per-row searches / extractions / fetches, the 2,000-row limit (see Failures)
class KeenableClient:
    def __init__(self, key: KeyRef, timeout_s: int = 400): ...
    def select(self, sql: str) -> SelectResult    # one MCP session per call, one try; raises KeenableError
    def select_retry(self, sql: str, show_preview=False, attempts=3) -> SelectResult  # tries again on this key (page reads)
    def fetch_all(self, result_set_id: str, order_by: str, page: int = 200, total_rows: int | None = None)
        -> Iterator[tuple[int, list[dict], str]]  # (offset, rows, page_result_set_id)

# pool.py
class KeyPool:
    def __init__(self, keys: list[KeyRef], max_parallel_per_key: int = 1): ...
    def client(self, label: str) -> KeenableClient
    def slot(self, label: str) -> ContextManager     # blocks until that key has a free slot
    def free_other(self, label: str) -> str | None  # another key with a free slot right now
    labels: list[str]

# stages.py
@dataclass(frozen=True)
class Stage: name: str; template: str; reads: tuple[str, ...]; ingest: str | None; order_by: str | None
STAGES: dict[str, Stage]
def render(stage: str, ids: dict[str, str], params: dict[str, object] | None = None) -> str
def seed_values(lines: list[dict]) -> str            # SQL VALUES body for S0, quotes escaped

# mappers.py
def map_rows(stage: str, rows: list[dict]) -> list[dict]   # canonical columns -> reducer wire rows

# stdb.py
class Stdb: call(reducer, args), sql(query) -> list[dict]
class RunWriter: begin(...), page(...), fail(...), finish(...)

# pipeline.py
def run_shard(run_id: str, shard_label: str, lines: list[dict], key_label: str,
              pool: KeyPool, stdb: Stdb, cfg: Config) -> None
def run(run_id: str, lines: list[dict], pool: KeyPool, stdb: Stdb, cfg: Config) -> None
    # splits lines into one shard per key, runs shards in threads

# service.py
def serve(pool, stdb, cfg) -> None    # polls for queued runs, claims one, runs it
```

CLI: `python -m sourcer serve` and `python -m sourcer run --bom file.csv|json [--run-id X]`. `python -m sourcer resolve --bom file | --line 'part|description' ...` runs only the resolve step and prints each line with its `route` and `resolve` (no search, no database).

## Module: reducers and tables

Start from the existing `module/src/index.ts`. Reducers called by the worker (identity
listed in env `INGEST_IDENTITIES`): `claim_run`, `begin_query`, `ingest_seed`,
`ingest_prelim`, `ingest_offers`, `ingest_verdicts`, `ingest_alternatives`,
`ingest_checks`, `fail_query`, `finish_shard`, `rebuild_doc`, `claim_alternatives`, `finish_alternatives`. Reducers any user may call
(a signed-in user once env `AUTH_ISSUERS` is set, anyone before; `README.md`, "Callers"):
`request_run(run_id, bom_name, lines BomLineIn[], build_qty u32, destination string)`,
which stores the lines and sets `run.status = 'queued'`; and
`upload_bom_csv(run_id, bom_name, csv string, build_qty u32, destination string)`, which
parses a CSV BOM inside the module (`module/src/csv.ts`) and then does the same; and
`request_alternatives(run_id, line_ids u32[])` for the run's owner (see "Alternatives on request").
`create_run(run_id, bom_name, n_lines, build_qty, destination, shards ShardSpec[], note)` (writer-only) creates a run directly in `running` (CLI `run`; idempotent for the same shard labels). `finish_query(run_id, query_key, result_set_id, total_rows option, duration_ms option, notes, cost_usd)` closes an intermediate query. `delete_run` stays writer-only.

Wire rows: the row types in `module/src/index.ts` are the source of truth, and `mappers.py` sends exactly their fields (an unknown or missing field is rejected). Optional fields, for example `seller_class`, are sent as `{"some": v}` / `{"none": []}`; `check_status`, `drop_in`, `verdict`, `role`, the mpns and the url of a check are plain. A query's rows replace the line's earlier rows of the same stage: the second verdict pass (batch number `b + 1000`, stage `S4`) is a newer query for the same lines and replaces the first pass's verdicts.

Frontend flow: call `upload_bom_csv` with the file's text, subscribe to the tables
filtered by that `run_id`, and render rows as they arrive. The worker (`serve`) sees the
queued run, claims it with `claim_run`, reads `run_request_line` and starts the chain.
CSV columns (header names matched loosely): part number (required), quantity,
description, reference price, reference designators, and `kind` (aliases `kind`, `type`; optional). `kind` is `generic` for a
line that has no manufacturer part number (the part number cell then holds a spec such as "100nF 0402") and `mpn` otherwise. An
absent or empty cell is guessed (`guessKind` in `csv.ts`, the same rule in `bom.py`): generic when the term is a number with a
unit (pF, nF, uF, uH, mH, k, M, R, ohm, also "4k7") optionally followed by qualifiers (package code such as 0402 or 0805,
tolerance, voltage, dielectric), or when the description names a resistor, capacitor, inductor, LED or ferrite and no token of
the term has 6 or more alphanumerics with both letters and digits. `kind` is carried on the request line, `bom_line`, the S0 seed
and the document's line. Generic lines are resolved to part numbers by `XG`, `S1G`, `S2G` (see Stages).

- `claim_run(run_id, worker_id, shards ShardSpec[])` moves a queued run to `running` and
  creates the shards; it fails if the run is not `queued` (two workers cannot both win).
- `run` gains `buildQty`, `destination`, `workerId`; status values
  `queued | running | complete | partial | failed | cancelled`. `cancelled` is final: set by `cancel_run({run_id})` (any signed-in user; queued or running runs, unfinished shards become `failed` with error `cancelled`, the worker stops the run at its next poll; finished runs are left alone) or by the worker (`close_run`, note `expired in queue` after `SOURCER_QUEUE_TTL_S`, or `left running by a stopped worker` for runs left running and not updated for 30 minutes at worker start). Late ingest and `finish_shard` calls for a cancelled run are ignored.
- `run_request_line` holds the requested BOM lines (`runId`, `lineId`, `mpn`,
  `qtyPerBoard`, `description`, `refPriceUsd`, `kind`) until the worker seeds them.
- `offer` gains the normalised and delivery columns listed above; `offer_check` is new
  (id `${runId}:${lineId}:${hash(url)}`), fed by `ingest_checks`.
- Stage order for staleness: `S0, S1, S3, S3B, S4, S5, S6, S6V, S8` (S4 is last of the first pricing round, so the second verdict pass does not make S3B stale).
- Wire names are snake_case; options are `{"some": v}` / `{"none": []}`.
- `assemble.ts` builds the run document. Its output must validate against
  `schema/sourcing-run.schema.json`.

## Line cache

A BOM line that an earlier run sourced is not sent to Keenable again: its rows are copied from that
run, one line at a time, so subscribers still see the lines arrive as a stream. Tables in
`module/src/cache_tables.ts`, reducers in `module/src/index.ts`, the worker in `worker/sourcer/cache.py`.
Only `serve` uses the cache; the CLI `run` sources every line.

| Table | Rows | Columns |
|---|---|---|
| `line_cache` (public) | the newest good result of a part | `key`, `run_id` (indexed), `line_id`, `cached_at` |
| `cached_line` (public) | the lines of a run that are answered from the cache | `id` (`<runId>:<lineId>`), `run_id` (indexed), `line_id`, `source_run_id`, `source_line_id`, `cached_at` (when the source run ended: the age of the offers), `replayed` bool |

- Key: `<kind>|<part term, trimmed, lower case, whitespace collapsed>|<need quantity>|<destination>`. Offers are
  priced for the need quantity (`qty_per_board` × `build_qty`) and dated for the destination, so the same part at
  another quantity is a miss.
- Write: when a run becomes `complete` or `partial`, every line whose shard is `done`, that has no line stage
  `running`, `paging` or `failed`, and whose `S4` verdict is not `NO_DATA` is stored under its key (a newer run
  replaces an older one). A line that was itself replayed is not stored again, so `cached_at` stays the time of
  the run that queried Keenable. `delete_run` removes the entries that point to the run.
- `plan_cache(run_id, ttl_s u32)` (writer): for a `queued` run, inserts one `cached_line` per request line with
  an entry at most `ttl_s` seconds old whose source rows still exist. A second call adds nothing to planned lines.
- `replay_line(run_id, line_id)` (writer): for a `running` run, copies the source line's `bom_line`, `prelim`,
  `offer`, `verdict`, `alternative`, `offer_check` and `line_stage` rows in one transaction and sets `replayed`.
  `stage` and all columns are kept; ids are new, `line_id` is this run's, `query_key` is
  `<runId>/CACHE/C0/b<lineId>/a1`. No `query` row is written and nothing is added to `cost_usd`. A second call,
  or a call for a cancelled run, does nothing. Delivery dates are the ones computed when the line was sourced.
- Worker: before `claim_run` it calls `plan_cache` with `SOURCER_CACHE_TTL_S`. The other lines are split into
  shards as before; the cached ones form one more shard with label `CACHE` and key label `cache`, which the
  worker replays (pause `SOURCER_CACHE_REPLAY_GAP_S` between two lines) and finishes with `finish_shard`. A
  run of cached lines only has just that shard. If a replay fails the shard is `failed` and the run `partial`.

## Alternatives on request (`module/src/alt_tables.ts`)

A run searches alternatives only for its flagged lines (`S5S`: verdict not OK, or lifecycle NRND, LAST_TIME_BUY,
OBSOLETE). The run owner can ask for alternatives for the other lines afterwards; the worker then runs only the
alternatives phase for them.

| Table | Rows | Columns |
|---|---|---|
| `alt_request` (public, row-level security by `run_id`) | one per request | `id` (`<runId>:A<n>`), `run_id` (indexed), `n` (1, 2, ... per run), `line_ids`, `status` (`queued` \| `running` \| `done` \| `failed`), `owner_id` (who asked, `''` for staff), `worker_id`, `credits` (charged), `error`, `created_at`, `updated_at`, `finished_at` |

- Eligible lines: seeded (`bom_line`) lines whose `kind` is not `generic`, that have no `alternative` row and were
  not in a `done` request of the run. Generic lines never get alternatives.
- `request_alternatives(run_id, line_ids u32[])` (user): only the customer who queued the run (`run.owner_id`)
  or a staff identity may call it; the run must not be `failed` or `cancelled`. Empty `line_ids`: every eligible
  line. A no-op while a request of the run is `queued` or `running` (a second click does nothing), and on a
  finished run when no requested line is eligible. On a `complete` or `partial` run `line_ids` is stored as the
  eligible requested lines; asked while the run is `queued` or `running`, the ids are stored as given (empty: all)
  and narrowed at claim. Billing: `ALT_PASS_CREDITS` in `alt_tables.ts`, default `0` (free); above 0 the owner
  is charged that many credits under `credit_event` id `alts:<request id>` in the same transaction.
- `claim_alternatives(id, worker_id)` (writer): a `queued` request of a `complete` or `partial` run becomes
  `running` with its eligible lines; with none left it is `done` at once (error `no line left to search`).
- `finish_alternatives(id, status, error)` (writer): status `done` or `failed`; a second call does nothing.
  A `queued` request may also be finished this way (run cancelled or failed before it was claimed).
- The pass writes its queries and rows like a run does (`begin_query`, `ingest_alternatives`, `ingest_offers`
  stage `S6`, `ingest_verdicts` stage `S6V`) under the shard that holds each line; `run.status` stays as it was,
  and the document is rebuilt after every ingested query and after each of the three reducers above.
- Run document: every line has `alt_search`, the status of the newest request that covers it, or null. A
  request still waiting for its run with no line ids covers every line that is not generic.

Worker (`serve`, `worker/sourcer/alternatives.py`): after the queued runs, while fewer than
`SOURCER_MAX_CONCURRENT_RUNS` runs and requests are active, it takes the oldest `queued` request. One whose run is
`queued` or `running` waits; one whose run is `failed`, `cancelled` or gone is finished as `failed`. Otherwise it calls
`claim_alternatives` and runs only the alternatives phase (`S5S`, `S5P`, `S5X`, `S5`, `S6C`, `S6R`, `S6`, `S6V`, with
the same retries, rate-limit pauses, key switching and halving as in a run) for the claimed lines:

- Lines are grouped by the shard that holds them (`bom_line.shard_label`, also `CACHE` for replayed lines); every
  query is written under that shard, on its key when the pool has it, else on a pool key. Per shard `T0` runs at
  batch 0 (reused when the shard ran it with the same SQL), then the lines go in batches of `SOURCER_BATCH_LINES`,
  batch numbers `10000000 + b` (the same in every pass, so a pass asked again after a failure reuses the queries
  that finished with identical SQL).
- No identification or pricing query is made. `{{verdict}}` (the line's `S4` rows), `{{prelim}}` (its `S1` row;
  `bom_mpn`, `pins`, `body_mm` from its `extra_json`) and `{{seed}}` (its `bom_line` row) are written into the SQL
  as `VALUES` cross-joined with the anchor result set, like `S0`. They come from the database instead of the run's
  result sets because lines replayed from the line cache have no result sets in the run. A line without a prelim
  row or an original `S4` row is not searched.
- `S5S` runs with `alt_scope = all`: every original line of the inputs is seeded, `flag_reason` keeps the reasons of
  a flagged line and is `requested` otherwise. Generic lines are never in a request, and `S5S` keeps only role
  `original`.
- New `S5` rows replace the line's earlier `S5` rows (none, since only lines without alternatives are requested);
  `S6`, `S6V` and `S8` line stages that were `done` become `stale`, as for any newer query of an earlier stage.
- When every shard ran through, `finish_alternatives(id, 'done')`; with any failed stage `failed`, with the
  failures in `error` (those lines can be asked for again). A worker that stops leaves the request `running`;
  the next `serve` runs it again (finished queries are reused), or fails it if it was claimed more than 30
  minutes earlier.

## Ordering MCP (`module/src/agent.ts`)

Agents source and order parts through an MCP server that the module serves itself:
`POST /v1/database/sourcer/route/mcp` (JSON-RPC 2.0, Streamable HTTP, stateless, plain JSON
replies; `GET` answers 405). Every request carries `Authorization: Bearer <API key>`; the module
hashes the key (SHA-256) and looks it up in `api_key`. Tools:

- `source_bom`: queues a run with `source = 'mcp'` through the same `queueRun` as `request_run`
  (at most 40 lines, 6 BOMs per hour per customer). Lines are merged by part and package; passives
  are sent as `"<value> <package>"` with kind `generic`.
- `get_quote`: reads the run document and prices each line per plan in EUR with the ECB rates
  (the shared rules in `module/src/pricing.ts`, which the web app uses as a copy). Lines without an in-stock offer are `unavailable`;
  pending lines turn unavailable 20 minutes after the quote.
- `place_order`: creates the order from the quote's run with `module/src/orders.ts` (priced on the
  server, owner = the key's customer, id `SO-` and 12 hex digits), then asks the web app's
  `POST /api/checkout` (header `x-sourcery-secret`) for a Creem checkout of that stored order and
  records it. The web app's Creem webhook moves it on (`paid`, `ordering`, `ordered`) through
  `/route/web/order/status`, as for every order.
- `list_orders`, `get_order`: the caller's orders, read from `purchase_order` and its lines.
- `get_credits`: the caller's `{balance, purchased, spent}` with `lineCost` (`LINE_COST`),
  `cachedLineCost` (`CACHED_LINE_COST`), `linesAffordable` and `buyUrl` (`MCP_WEB_URL/dashboard/credits`).

Credits: `source_bom` is charged by `queueRun` like any run (see "Credits"). Its reply adds
`credits: {charged, balance}`; `get_quote` adds `creditsCharged`, the `run:` charge less the
`cache:` and `refund:` events of that run. A refusal for want of credits is a tool error with the
module's `No credits left: ...` text and the buy link; no quote or run is created.

Sign-in (OAuth 2.1): agents that speak MCP OAuth (Codex, Claude Code) need no key. A request
without a valid key (any method) gets 401 with `WWW-Authenticate: Bearer ...,
resource_metadata="<routes>/oauth-protected-resource"`; `GET /route/oauth-protected-resource`
(RFC 9728) names `MCP_WEB_URL` as the authorization server. The web app (`web/lib/oauth.ts`) does
dynamic client registration, the consent page (`/dashboard/agents/authorize`, Clerk sign-in) and the
token exchange (PKCE S256); the access token it issues is an API key registered through
`/route/agent/keys`, so the module checks it like any other key.

Routes for the web app only, authenticated with header `x-sourcery-secret: <SOURCER_MCP_SECRET>`:
`POST /route/agent/keys` `{keyId, hash, prefix, name, userId, userEmail, userName}` registers a key
the web app made (the key itself never reaches the module), `GET /route/agent/keys?user=<id>`,
`POST /route/agent/keys/revoke` `{keyId, userId}`, `GET /route/agent/orders?user=<id>`.

Tables `api_key`, `agent_quote`, `agent_order` (`module/src/agent_tables.ts`) are private. Module env,
both optional: `SOURCER_MCP_SECRET` (at least 24 characters, the same value as the web app's; without
it the `/agent/*` routes answer 403, so no keys can be made) and `MCP_WEB_URL` (the web app's public
base URL; without it `place_order` reports that ordering is not configured; module HTTP calls to
loopback addresses fail). The deploy writes them from the repo secret `SOURCER_MCP_SECRET` and the repo variable
`MCP_WEB_URL`.

## Owners and access (`module/src/access.ts`)

`run.owner_id` and `purchase_order.owner_id` hold the Clerk user id (JWT subject) of the customer;
`upload_bom_csv` and `request_run` set it from the caller's token, MCP runs from the API key. The
run and order tables stay public, but row-level security limits every caller to the rows of the
runs and orders it holds a grant for in `access_grant`: the customer's session identity, plus the
worker and `SERVICE_IDENTITIES` for everything. Runs and orders from before grants existed get the
staff grants on the first writer call after the deploy (`migration_mark` `grants_v1`). The view
`run_queue` (`created_at`, `status` of every queued or running run, no ids) lets a customer see how
many runs are ahead of theirs. `cancel_run` takes only the caller's own run.

## Web app routes (`module/src/web_routes.ts`)

`/v1/database/sourcer/route/web/*`, header `x-sourcery-secret: <SOURCER_MCP_SECRET>`, called by the
web server for its signed-in customers (it passes their Clerk user id) and admins (`user=*`, checked
by the web server against `ADMIN_EMAILS`): `GET /web/runs?user=`, `GET /web/run?id=` (run, live
document and `cached`: one `{line_id, source_run_id, source_line_id, cached_at, replayed}` per line answered from the line cache), `GET /web/orders?user=`, `GET /web/order?id=` (lines and `events`),
`POST /web/orders {userId, runId, mode, picks, board, destination}` (the order is priced here from
the run with `pricing.ts`; lines without a price are left out and listed in `unpriced`),
`POST /web/order/checkout {id, record}`, `POST /web/order/status {id, status, detail, actor, paidCents?,
paymentId?, supplierOrderId?, lines?, force?}` (`force` only with `actor: "admin"`), `GET /web/ops`,
`POST /web/settings`, `POST /web/rescue {keys}` or `{unrescue}`, `POST /web/profile {userId, destination}`,
`GET /web/export?user=`, `POST /web/account/delete {userId}` (deletes the customer's runs, keys and
quotes; their orders stay for the books without an owner), `GET /web/credits?user=`
(`{balance, purchased, spent}`), `POST /web/credits {userId, credits, eventId, reason}` (books the
change once per `eventId`, answers `booked: false` for a repeat).

## Credits (`module/src/credits.ts`)

One credit is one cent. Every run a customer queues (`upload_bom_csv`, `request_run`, MCP
`source_bom`) costs `LINE_COST` = 50 credits per line, taken from the private `credit_account`
(`user_id`, `balance`, `purchased`, `spent`) in the same transaction; without them the call fails
with `No credits left: ...` and no run is created. Runs without an owner (worker, CLI, staff) are
free. A line that `plan_cache` answers from the line cache costs `CACHED_LINE_COST` = 5: the other
45 go back when the hit is planned. A run cancelled while still `queued` (`cancel_run`, or the
worker's `close_run`) gets back what it still holds. Every change is one row in the private
`credit_event` (`id` = `creem:<checkout id>`, `run:<run id>`, `cache:<run id>:<line id>`,
`refund:<run id>`, `risk:<uuid>`, `risk-refund:<uuid>`, `signup:<user id>`; `user_id`, `delta`,
`reason`, `at`), which makes each booking happen once. The web app adds bought credits through
`POST /web/credits` and takes 50 for a part risk analysis the same way, with a negative number.

Until 2026-12-04 a credit was one run (5 EUR). The first booking, balance read or worker call
after that deploy multiplies every account by 500 once (`rescale:<user id>`, marker `rescale:done`).

## Run document (what `assemble.ts` returns and `run_doc.json` stores)

```jsonc
{
  "schema_version": "1.0",
  "run": { "run_id": "", "bom_name": "", "status": "complete", "build_qty": 10,
           "destination": "FI", "created_at": "", "finished_at": "", "cost_usd": 0,
           "queries_ok": 0, "shards": [{ "label": "", "key_label": "k0", "status": "done", "line_ids": [1] }] },
  "lines": [{
    "line_id": 1, "mpn": "", "kind": "mpn", "qty_per_board": 1, "need_qty": 10, "description": null, "ref_price_usd": null,
    "identity": { "orderable_mpn": "", "manufacturer": "", "package": "", "function": "",
                  "lifecycle": "ACTIVE", "lifecycle_sources": [{ "url": "", "raw": "", "quote": "" }],
                  "datasheet_url": null, "product_url": null },
    "verdict": { "verdict": "OK", "need_qty": 10, "total_standard_stock": 0,
                 "best": { "seller": "", "mpn": "", "unit_price_usd": 0, "ext_price_usd": 0, "url": "" },
                 "ref_price_usd": null, "price_ratio": null, "lead_weeks_min": null,
                 "eta_standard_earliest": null, "eta_overall_earliest": null },
    "offers": [ /* Offer */ ],
    "alternatives": [{
      "mpn": "", "manufacturer": null, "drop_in": "drop_in_check", "tag_basis": "",
      "diff_class": null, "package_match": null, "package": null, "orderable": true,
      "differences": null, "compatibility": null, "n_pages": 1, "n_hosts": 1,
      "evidence": [""], "urls": [""],
      "verdict": { /* same shape as the line verdict */ },
      "offers": [ /* Offer */ ]
    }],
    "alt_search": null,           // queued | running | done | failed: newest alternatives request for the line
    "progress": { "S1": "done", "S3": "done" }
  }]
}
```

`Offer`:

```jsonc
{
  "stage": "S3", "seller": "", "seller_class": "standard", "offered_mpn": "", "supplier_pn": null,
  "stock": 0, "stock_raw": "", "moq": null, "currency": "USD",
  "price_breaks": [{ "qty": 1, "price": 0 }], "unit_price_at_need": null, "order_qty": null,
  "order_multiple": null, "full_reel_qty": null, "ext_price": null,
  "packaging": null, "date_code": null, "condition": null, "warranty_claim": null,
  "delivery": { "basis": "in_stock", "eta_earliest": "2026-12-07", "eta_latest": "2026-12-09",
                "ships_from": "US", "outside_eu": true, "dispatch_days": 0, "transit_days": 2,
                "factory_lead_weeks": null, "next_incoming_date": null, "next_incoming_qty": null,
                "shipping_basis": "" },
  "links": { "source_url": "", "buy_url": null, "search_url": null },
  "evidence": { "stock": [""], "price": [""] },
  "check": { "status": "confirmed", "fresh_stock": 0, "fresh_unit_price": 0, "checked_at": "" },
  "flags": [""],
  "provenance": { "query_key": "", "result_set_id": "", "src": "search" }
}
```

`order_qty` is what would be bought from this seller for the line's whole `need_qty` (one order line per part,
never split per board), `unit_price_at_need` the unit price at that quantity, and `ext_price` = `order_qty` ×
`unit_price_at_need` in the offer's currency (null when either is unknown). `order_multiple` and `full_reel_qty`
are as read from the page (`offer` table columns `order_multiple`, `full_reel_qty`, option f64, null on older rows).

## Dashboard (control center)

Tables and reducers behind `web/app/dashboard/**`, in the same database `sourcer`. Tables are in
`module/src/ops_tables.ts`, reducers at the end of `module/src/index.ts`, the worker in
`worker/sourcer/risk.py` and `verda.py`. The dashboard tables refer to an order line only by
`<orderId>:<lineIndex>`, the key the dashboard already uses; orders placed through the web app are
recorded in `purchase_order` / `purchase_order_line` (see Orders below).

All five tables are public; subscribe to them or read `GET /v1/database/sourcer/route/ops`
(optional `?run=<id>`), which returns
`{settings, rescues, needs_attention, findings, analyses, integrations}` in snake_case.

| Table | Rows | Columns |
|---|---|---|
| `ops_settings` | one, `id = 0`; absent means the defaults 8 / 90 / 8 / 3 | `margin_pct`, `on_time_target`, `min_lines`, `auto_rescue_days`, `updated_at` |
| `rescue` | one per rescued order line | `key` (`<orderId>:<lineIndex>`), `order_id`, `line_index`, `created_at` |
| `risk_analysis` | one per request | `id`, `scope` (`run` \| `orders` \| `suppliers`), `subject`, `status` (`queued` \| `running` \| `done` \| `failed`), `model`, `summary`, `error`, `n_findings`, `input_tokens`, `output_tokens`, `requested_at`, `started_at`, `finished_at`; `input_json` is emptied once the analysis ends |
| `risk_finding` | the current findings | `id`, `analysis_id`, `scope`, `subject`, `ref`, `title`, `category`, `severity` (`high` \| `medium` \| `low`), `score` (0..100), `headline`, `detail`, `action`, `needs_attention`, `rank`, `evidence[]`, `status` (`open` \| `dismissed`), `created_at` |
| `integration_status` | one per integration | `name` (`inference`, `risk_worker`, `keenable`), `state` (`on` \| `off` \| `error`), `detail`, `checked_at` |

"Needs attention" is `risk_finding` where `needs_attention` and `status = 'open'`, ordered by
`score` descending; `rank` is the position inside one analysis (1 = first, 0 = not in the queue).
`ref` is `<runId>:<lineId>` for scope `run`, `<orderId>:<lineIndex>` (or a supplier name) for
`orders`, the supplier name for `suppliers`. Categories: `no_source`, `single_source`,
`broker_only`, `thin_stock`, `price`, `lead_time`, `lifecycle`, `no_alternative`, `data_quality`,
`late_delivery`, `supplier_reliability`, `supplier_concentration`, `other`. When an analysis of a
scope and subject finishes, its findings replace the earlier ones of that scope and subject; a
finding that was dismissed stays dismissed if the same `ref` and `category` come back.
`integration_status` rows are only as fresh as `checked_at` (the worker writes them every minute).

Reducers of the staff (worker and `SERVICE_IDENTITIES`); admins reach them through the web app's
`/route/web/settings` and `/route/web/rescue`:

- `set_settings(margin_pct f64, on_time_target f64, min_lines u32, auto_rescue_days u32)`, clamped to 0..50, 50..100, 1..100, 1..14.
- `rescue_lines(keys string[])`, 1..200 keys of the form `<orderId>:<lineIndex>`; `unrescue_line(key)`. A rescue records the decision only; no order is placed.

Reducers any user may call (`README.md`, "Callers"):

- `request_risk_analysis(id, scope, subject, input_json)`. `id` is chosen by the caller (`[A-Za-z0-9_.:-]`, up to 160), a repeated id is ignored. At most 20 analyses wait at a time.
  - `run`: `subject` is a run id, `input_json` is `""`. The worker also queues this by itself for every run that ends `complete` or `partial`, with id `run:<run id>`.
  - `orders`: `subject` `""`, `input_json` `{"today": "2026-12-03", "lines": [{"ref": "SO-1042:3", "part": "", "qty": 0, "supplier": "", "customer": "", "line_value_eur": 0, "promised": "2026-12-01", "delay_days": 0, "rescue_cost_eur": 0}], "suppliers": [...]}`. Only `ref` is required; every other field is passed to the model as it is. `suppliers` is optional context.
  - `suppliers`: `subject` `""`, `input_json` `{"settings": {"on_time_target": 90, "min_lines": 8}, "suppliers": [{"supplier": "LCSC", "lines": 0, "late_lines": 0, "on_time": 0.7, "avg_lead_days": 0, "avg_delay_days": 0, "spend_eur": 0, "rescue_spend_eur": 0}]}`. Only `supplier` is required.
  - `input_json` holds at most 60 000 characters.
- `set_finding_status(id, status)`, `open` or `dismissed`.

Reducers of the worker identity: `claim_analysis(id, model)` (fails unless queued, or running for
more than ten minutes), `ingest_findings(id, summary, findings FindingIn[], input_tokens, output_tokens)`,
`fail_analysis(id, error)`, `report_status(name, state, detail)`.

Risk worker (`python -m sourcer risk`): sends the facts of one analysis to a model on Verda
managed inference (`POST https://inference.verda.com/v1/chat/completions`, streamed, JSON mode)
and stores the answer. For a run the facts are taken from `run_doc` (per line: verdict, offers by
seller class, up to 8 offers, up to 4 alternatives, stages not done). A finding is kept only if
its `ref` is one of the refs in the facts, so the model cannot report on a line that does not
exist; the numbers inside `headline` and `detail` are the model's wording and are not checked.

| Variable | Meaning | Default |
|---|---|---|
| `VERDA_INFERENCE_API_KEY` | inference API key (not a Cloud API credential); never logged | – |
| `VERDA_INFERENCE_MODEL` | model id | first enabled of `deepseek-4-1-flash-1017`, `glm-5-4`, `kimi-k3-1-pro` |
| `VERDA_INFERENCE_BASE_URL` | API host | `https://inference.verda.com` |
| `VERDA_REASONING_EFFORT` | `reasoning_effort` sent with each request | the model's default |
| `RISK_MAX_TOKENS` | `max_tokens`, reasoning included | `32000` |
| `RISK_POLL_INTERVAL_S` | seconds between polls | `5` |
| `RISK_AUTO_RUNS` | `0`: do not queue analyses for finished runs | on |

## Orders

Purchase orders placed by the web app after a sourcing run, in the same database `sourcer`.
Tables in `module/src/order_tables.ts`, reducers and routes at the end of `module/src/index.ts`.
The payment (Creem) and the supplier order (Mouser) happen on the web server and in the worker;
these rows record what was ordered and how far it got.

| Table | Rows | Columns |
|---|---|---|
| `purchase_order` (public) | one per order | `id` (caller's order id), `run_id` (`""` without a sourcing run), `board`, `mode` (`cheapest` \| `best` \| `fastest`), `status` (see below), `total_cents` u64 (quoted to the customer), `currency` (`EUR`), `checkout_id` (Creem, `""` until known), `detail`, `placed_at`, `updated_at`, `cart_key` option string, `cart_total_cents` option u64, `extra_cents` u64 (0 until priced) |
| `purchase_order_line` (public) | one per line | `key` (`<orderId>:<lineIndex>`), `order_id` (indexed), `line_index`, `part`, `mpn`, `qty` u32, `supplier`, `supplier_pn`, `unit_price_eur` f64, `lead_days` u32, `source_url`, `status` (`pending` \| `ordered` \| `skipped` \| `failed`), `supplier_order_id`, `detail`, `category`, `origin`, `need_qty` u32 (pieces the boards need; `qty` is what is bought from the supplier and is at least that; 0 on lines from before the column) |
| `creem_event` (private) | one per Creem webhook delivery | `id` (Creem event id), `body` (raw request body), `signature` (`creem-signature` header, `""` if absent), `received_at`, `handled` bool |

`purchase_order_line.key` equals the `rescue` key and the `ref` of risk findings of scope `orders`.
Strings the module did not get are `""`; optional fields are `null` in the route and
`{"some": v}` / `{"none": []}` on the wire.

Status of an order, forward only by rank:

```
placed -> priced -> paid -> ordering -> ordered
any status that is not final (ordered, failed, cancelled) -> failed | cancelled
```

Skipping ahead is allowed (`placed -> paid` directly), repeating the current status keeps it and only stores a non-empty `checkout_id` or `detail`,
any other move is refused with an error. A line starts `pending`.

Every order has an owner (`owner_id`, the Clerk user id; `""` for orders from before owners were
stored). Customers create, pay and read orders only through the web app, which calls the routes in
"Web app routes" below; every status change is recorded in `order_event` (private). Reducers of
the staff (worker and `SERVICE_IDENTITIES`), for the worker and server-side tools. HTTP body keys are
snake_case, `POST /v1/database/sourcer/call/<reducer>` with a JSON object:

- `place_order {"id", "run_id", "board", "mode", "total_cents", "lines_json"}`. `id` is 1..80
  characters of `[A-Za-z0-9_.:-]`; an existing `id` is refused. `lines_json` is a JSON array (1..2000 entries, at most 1 000 000 characters) of
  `{"part", "mpn"?, "qty", "need_qty"?, "supplier", "supplier_pn"?, "unit_price_eur", "lead_days", "source_url"?}`;
  the array index is the line index. `part` and `supplier` are required, `qty` is an integer
  1..10 000 000 (what is bought), `need_qty` an integer 0..10 000 000 (absent: 0), `unit_price_eur` 0..1 000 000, `lead_days` an integer 0..3650; strings are bounded
  (`part` 200, `mpn`/`supplier`/`supplier_pn` 120, `source_url` 2000, `board` is cut at 200). The
  order starts `placed`, `currency` `EUR`.
- `set_order_status {"id", "status", "checkout_id", "detail"}`: moves the order as above. An empty
  `checkout_id` or `detail` keeps the stored value.
- `set_order_lines_status {"keys", "status", "supplier_order_id", "detail"}`: `keys` is an array
  of 1..2000 line keys, unknown keys are ignored; empty `supplier_order_id` or `detail` keep the
  stored value.

Reducers of the worker identity (`INGEST_IDENTITIES`):

- `set_order_priced {"id", "cart_key", "cart_total_cents", "extra_cents", "lines_json"}`, with
  `cart_key` and `cart_total_cents` as options (`{"some": "cart-1"}` / `{"none": []}`).
  `lines_json` is a JSON array of `{"key", "supplier_pn", "unit_price_eur", "status"}` with status
  `pending` or `skipped`; those lines are updated (an empty `supplier_pn` keeps the stored one), a key
  of another order is an error, an unknown key of this order is ignored. Moves the order from
  `placed` to `priced`; on a `priced` order it only updates; any other status is an error.
- `mark_creem_event_handled {"id"}`: a second call does nothing, an unknown id is an error.

Routes:

- `GET /v1/database/sourcer/route/orders` (optional `?id=<orderId>`): `{"orders": [{...order,
  "lines": [...]}]}` in snake_case, newest `placed_at` first, at most 200 orders; lines by
  `line_index`. Unknown `id` gives `{"orders": []}`.
- `POST /v1/database/sourcer/route/creem-webhook`: the Creem webhook URL. Stores the raw body and
  the `creem-signature` header in `creem_event` with the body's `id` and answers 200
  `{"ok": true, "duplicate": false}` (`true` for an id already stored, which is not stored again).
  400 for a body that is not JSON or has no string `id`, 413 above 65 536 bytes. The signature is
  not checked here (the secret is only on the worker): the worker must verify `signature` (HMAC of
  `body`) before acting on an event.

The worker reads unhandled events from the public view `creem_event_queue` (same columns as
`creem_event`), which returns the rows with `handled = false` to an identity listed in
`INGEST_IDENTITIES` and no rows to anyone else: `SELECT * FROM creem_event_queue` over
`POST /v1/database/sourcer/sql` with the worker token, the way it reads queued runs, or a
subscription. `creem_event` itself is private and only readable by the database owner.

## Demo data

`demo/<name>.json` is a recorded run: lines, the canonical rows of every stage (`S1`, `S3`, `S4`, `S3B`, `S5`, `S6`, `S6V`, `S8`), and a `risk` block (discrete scores 25/45/65/80/95, red from 70). Date columns are offsets (`eta_earliest_in_days`), turned into dates on the day of the load. `demo/build.py` writes `demo/3486_ci_main_pcb_v2.json` from `demo/3486_ci_main_pcb_v2.bom.csv`: part facts and the replacement parts of the obsolete lines are from DigiKey product pages (2026-12-03), stock, price breaks, sellers, dates and scores are made up (seeded, same output on every build).

- `python -m sourcer demo --file demo/X.json [--run-id ID] [--replace] [--dry-run]` writes it through the writer reducers (`create_run`, `begin_query`, `ingest_*`, `finish_shard`) as the finished run `demo-<name>` (cost 0, no Keenable call, needs only `STDB_TOKEN`). The module then puts its lines into `line_cache`, so the same BOM uploaded from the web (build quantity 1, destination `FI`) is replayed line by line instead of queried. The risk findings (at most 60, the highest scores) are stored under the analysis id of the run.
- `serve` loads every file of `SOURCER_DEMO_DIR` (default `demo/` next to `worker/`) at start and again when its cache entries are older than half of `SOURCER_CACHE_TTL_S`, a first load at once, a reload only while no run is queued or running (checked again every 20 s). `SOURCER_DEMO=0` turns that off; `SOURCER_CACHE_TTL_S=0` (cache off) also disables it.
- A run whose every line is cached from one `demo-` run (so: the demo board, no other BOM) is not replayed in one step but performed: `serve` claims it with the usual shards (one per key, labels `k0` ...) and `demo.perform` writes every stage query of the pipeline (`S0`, `T0`, `S1A`, `S1`, `S2`/`XG`/`S1G`/`S2G`, `S3R`, `S3`, `S4`, broker pass and second `S4`, `S5S`..`S6V` for the lines with alternatives, `S8R`, `S8`) through `begin_query` and the ingest reducers, with a pause per query, so the page shows the loading bar, the phases and a query count (about 190, 0.10 USD each as on a real run) although nothing is queried. Every shard takes `SOURCER_DEMO_SECONDS` (default 10); the first 20 percent of it is reading the BOM and identifying the first batch, and the lines with alternatives are first in their shard, so the obsolete parts show up after about 3 s. The run is not indexed in `line_cache` (its `cached_line` rows exist), so the next upload is performed again. A run interrupted by a restart is performed again.
- Its risk findings (refs moved to the run) are stored at the start, so the risk worker needs no inference call for it.
- Any other BOM, even one that shares lines with the demo board, ignores the demo rows and is sourced as usual (`cache.whole_demo_only`).

## Part chat (`module/src/chat_tables.ts`, `worker/sourcer/part_chat.py`)

The schematic page's part chat (web `app/api/part-chat`) asks the model through this service; the
web app holds no Verda key. One row of the private table `part_chat_turn` is one question and its
answer. Turns are free (no credits).

| Column | Meaning |
|---|---|
| `id` | `pc-<uuid>`, made by the module |
| `owner_id` | the customer's Clerk user id, passed by the web server (indexed) |
| `status` | `queued` → `running` → `done` \| `failed` (indexed) |
| `request_json` | `{context, messages}` as posted; emptied when the turn ends |
| `answer_json` | the model's turn, one JSON object `{say, questions, spec, pick?}` |
| `error`, `model`, `created_at`, `updated_at` | text shown to the customer on failure, model id that answered |

Web routes (secret header as for every `/web/*` route):

- `POST /route/web/part-chat {owner_id, context, messages}` → `{id}`. 400 with `{error}` for the limits
  of the old web route: `context` a JSON object of at most 20,000 characters, at most 30 messages,
  each `{role: user|assistant, content}` of at most 6,000 characters, the last one from the user (an
  empty list starts the chat). 409 `{error}` while the owner has a turn queued or running; 503 when
  100 turns are open in all. Turns created more than 24 h ago are deleted on every insert.
- `GET /route/web/part-chat?id=&owner_id=` → `{status}`, `{status: "done", answer}` or
  `{status: "failed", error}`; 404 for an unknown id or another owner. A turn open for more than
  180 s is failed here (and no longer blocks the owner's next turn).

Worker (`python -m sourcer chat`, started by `deploy/entrypoint.sh` when `VERDA_INFERENCE_API_KEY`
is set, its own process next to the risk worker): polls the view `part_chat_queue` (the queued turns,
rows only for the `INGEST_IDENTITIES` caller) every `PART_CHAT_POLL_INTERVAL_S` (1 s), answers up to
`PART_CHAT_WORKERS` (4) turns at once and fails a turn after `PART_CHAT_TIMEOUT_S` (120 s). The model
is the risk worker's (`VERDA_INFERENCE_MODEL` or `pick_model`), with JSON mode and
`PART_CHAT_MAX_TOKENS` (6000). Reducers, writer identity only:

- `claim_part_chat(id, model)`: queued → running (a running turn older than 180 s may be claimed again).
- `finish_part_chat(id, answer_json)`: running → done; `answer_json` must be a JSON object of at most 60,000 characters.
- `fail_part_chat(id, error)`: → failed; a no-op on a finished turn.

It reports `part_chat` in `integration_status`.
