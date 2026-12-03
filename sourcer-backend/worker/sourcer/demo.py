"""Demo data: a recorded run goes into the database as if the worker had just sourced it.

`python -m sourcer demo --file demo/<board>.json` reads a dataset (CONTRACT.md, "Demo data"), creates a run
for it and writes every stage through the same writer reducers a real run uses (`create_run`, `begin_query`,
`ingest_*`, `finish_shard`). When the last shard is finished the module indexes the run in its line cache, so
uploading the same BOM from the web app afterwards replays these lines instead of querying Keenable. Nothing
here talks to Keenable and nothing is charged: the run costs 0 and its queries carry the tag `demo`.

The rows are the canonical stage columns (CONTRACT.md, "Canonical output columns"); `mappers.py` turns them
into wire rows. Dates are written as offsets: a column `eta_earliest_in_days: 9` becomes `eta_earliest` = the
day of the upload plus 9 days, so that a cached demo never shows arrival dates in the past.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import threading
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from .mappers import map_rows
from .risk import run_analysis_id
from .stdb import ReducerError, RunQueue, RunWriter, Stdb, _lit

log = logging.getLogger("sourcer.demo")

PREFIX = "demo-"                # run ids of demo runs; their risk findings are reused for runs replayed from them
CHECK_EVERY_S = 600
RETRY_S = 20                    # when a load failed or a reload waits for the queue
MAX_FINDINGS = 60               # what the module accepts per analysis: the highest scores are kept
SHARD = "DEMO"                  # label of the one shard of a demo run
KEY_LABEL = "demo"              # shown where the other shards show their Keenable key label
TAG = "demo"
BATCH_LINES = 5
# Stages a dataset may carry rows for, in the order the pipeline runs them. S3B is the broker pass, S6 and S6V price
# and judge the alternatives, S8 re-reads the pages behind the best answers.
STAGES = ("S1", "S3", "S4", "S3B", "S5", "S6", "S6V", "S8")
SUFFIX = "_in_days"


class DemoError(Exception):
    """The dataset is malformed."""


def read(path: str) -> dict:
    """Load and check a dataset file."""
    with open(path, encoding="utf-8") as f:
        ds = json.load(f)
    check(ds)
    return ds


def version(ds: dict) -> str:
    """Short digest of the dataset; stored in the run's note, so that a changed file is loaded again."""
    return hashlib.sha256(json.dumps(ds, sort_keys=True, separators=(",", ":")).encode()).hexdigest()[:12]


def check(ds: dict) -> None:
    if not isinstance(ds, dict) or not isinstance(ds.get("lines"), list) or not ds["lines"]:
        raise DemoError("the dataset needs a non-empty `lines` list")
    seen: set[int] = set()
    for i, line in enumerate(ds["lines"]):
        where = f"lines[{i}]"
        for key in ("line_id", "mpn", "qty_per_board", "kind"):
            if key not in line:
                raise DemoError(f"{where}: missing `{key}`")
        if line["kind"] not in ("mpn", "generic"):
            raise DemoError(f"{where}: `kind` must be mpn or generic")
        if line["line_id"] in seen:
            raise DemoError(f"{where}: duplicate line_id {line['line_id']}")
        seen.add(line["line_id"])
        for stage, rows in (line.get("stages") or {}).items():
            if stage not in STAGES:
                raise DemoError(f"{where}: unknown stage {stage!r} (known: {', '.join(STAGES)})")
            if not isinstance(rows, list):
                raise DemoError(f"{where}.{stage}: rows must be a list")
            for row in rows:
                if row.get("line_id", line["line_id"]) != line["line_id"]:
                    raise DemoError(f"{where}.{stage}: a row names another line_id")


def _dated(row: dict, today: date) -> dict:
    """Copy of a row with every `<column>_in_days` turned into the ISO date `<column>`."""
    out = {}
    for k, v in row.items():
        if k.endswith(SUFFIX):
            if v is not None:
                out[k[: -len(SUFFIX)]] = (today + timedelta(days=int(v))).isoformat()
        else:
            out[k] = v
    return out


def rows_of(ds: dict, stage: str, line_ids: list[int], today: date) -> list[dict]:
    """The canonical rows of one stage for the given lines, with `line_id` filled in."""
    wanted = set(line_ids)
    out = []
    for line in ds["lines"]:
        if line["line_id"] not in wanted:
            continue
        for row in (line.get("stages") or {}).get(stage, []):
            out.append(_dated({"line_id": line["line_id"], **row}, today))
    return out


def seed_rows(ds: dict) -> list[dict]:
    return [{"line_id": l["line_id"], "mpn": l["mpn"], "qty_per_board": l["qty_per_board"],
             "description": l.get("description"), "ref_price_usd": l.get("ref_price_usd"), "kind": l["kind"]}
            for l in ds["lines"]]


def plan(ds: dict, today: date) -> list[tuple[str, int, list[int], int]]:
    """The queries `upload` will make: (stage, batch, line ids, row count), in order. A stage is queried only for
    the lines that have rows for it (alternatives, for example, only for the obsolete lines)."""
    ids = [l["line_id"] for l in ds["lines"]]
    steps: list[tuple[str, int, list[int], int]] = [("S0", 0, ids, len(ids))]
    has = {l["line_id"]: {s for s, rows in (l.get("stages") or {}).items() if rows} for l in ds["lines"]}
    # the refresh (S8) is one query for the whole shard, every other stage goes in batches of lines
    batches = [ids[i:i + BATCH_LINES] for i in range(0, len(ids), BATCH_LINES)]
    for stage in STAGES:
        for b, chunk in enumerate([ids] if stage == "S8" else batches):
            lines = [i for i in chunk if stage in has[i]]
            if lines:
                steps.append((stage, b, lines, len(rows_of(ds, stage, lines, today))))
            if stage == "S3B" and lines:             # the verdicts are made again over the broker offers
                steps.append(("S4", b + 1000, lines, len(rows_of(ds, "S4", lines, today))))
    return steps


def upload(ds: dict, stdb: Stdb, run_id: str, *, replace: bool = False, today: date | None = None) -> dict:
    """Write the dataset as the finished run `run_id`. Returns what was written.

    An existing run of that id is an error unless `replace` (the old run and its cache entries are deleted first)."""
    today = today or datetime.now(timezone.utc).date()
    check(ds)
    queue = RunQueue(stdb)
    if queue.status_of(run_id) is not None:
        if not replace:
            raise DemoError(f"run {run_id} exists already (pass --replace to delete it and load the dataset again)")
        log.info("deleting the existing run %s", run_id)
        stdb.call("delete_run", {"run_id": run_id})

    ids = [l["line_id"] for l in ds["lines"]]
    shard = {"label": SHARD, "key_label": KEY_LABEL, "line_ids": ids}
    queue.create_run(run_id, ds.get("bom_name", "board"), len(ids), int(ds.get("build_qty", 1)),
                     str(ds.get("destination", "FI")), [shard], f"{ds.get('note', 'demo data')} {version(ds)}")
    writer = RunWriter(stdb, run_id, SHARD, KEY_LABEL)
    written = {"queries": 0, "rows": 0}
    try:
        for stage, batch, line_ids, _ in plan(ds, today):
            rows = seed_rows(ds) if stage == "S0" else rows_of(ds, "S4" if stage == "S4" else stage, line_ids, today)
            qk = writer.begin(stage, batch, 1, line_ids, TAG, f"demo {stage} batch {batch}")
            writer.page(qk, stage, map_rows(stage, rows), total_rows=len(rows), duration_ms=0, cost_usd=0.0,
                        n_queries=0)
            written["queries"] += 1
            written["rows"] += len(rows)
    except Exception as e:                                    # noqa: BLE001 - leave no half-written run behind
        log.error("run %s: %s, finishing the shard as failed", run_id, e)
        writer.finish("failed", str(e)[:300])
        raise
    writer.finish("done")
    written["findings"] = write_risk(stdb, run_id, ds)
    return written


def write_risk(stdb: Stdb, run_id: str, ds: dict) -> int:
    """Store the dataset's risk analysis for the run, the way the risk worker would (it then leaves the run alone:
    it queues an analysis only for runs that have none). An existing analysis stays: a reloaded demo run has the
    same run id and line ids, so its findings still apply."""
    risk = ds.get("risk")
    if not risk:
        return 0
    aid = run_analysis_id(run_id)
    if stdb.sql(f"SELECT id FROM risk_analysis WHERE id = {_lit(aid)}"):
        return 0
    refs = {l["line_id"] for l in ds["lines"]}
    top = sorted((f for f in risk["findings"] if f["ref_line"] in refs), key=lambda f: -f["score"])[:MAX_FINDINGS]
    findings = [_finding(f"{run_id}:{f['ref_line']}", f) for f in top]
    stdb.call("request_risk_analysis", {"id": aid, "scope": "run", "subject": run_id, "input_json": ""})
    stdb.call("claim_analysis", {"id": aid, "model": "demo"})
    stdb.call("ingest_findings", {"id": aid, "summary": risk.get("summary", ""), "findings": findings,
                                  "input_tokens": 0, "output_tokens": 0})
    return len(findings)


def _finding(ref: str, f: dict) -> dict:
    return {"ref": ref, "title": f["title"], "category": f["category"], "severity": f["severity"], "score": int(f["score"]),
            "headline": f["headline"], "detail": f.get("detail", ""), "action": f.get("action", ""),
            "needs_attention": bool(f.get("needs_attention")), "evidence": list(f.get("evidence") or [])}


def copy_findings(stdb: Stdb, run_id: str) -> int:
    """For a run whose every line was replayed from a demo run: give it that run's risk findings (refs moved to this
    run) instead of waiting for an inference call. Returns the number of findings, 0 when it does not apply."""
    wanted = {int(r["line_id"]) for r in stdb.sql(f"SELECT line_id FROM run_request_line WHERE run_id = {_lit(run_id)}")}
    cached = {int(r["line_id"]): r for r in stdb.sql(f"SELECT * FROM cached_line WHERE run_id = {_lit(run_id)}")}
    if not wanted or set(cached) != wanted or not all(str(c["source_run_id"]).startswith(PREFIX) for c in cached.values()):
        return 0
    aid = run_analysis_id(run_id)
    if stdb.sql(f"SELECT id FROM risk_analysis WHERE id = {_lit(aid)}"):
        return 0
    findings, summary = [], ""
    for src in sorted({c["source_run_id"] for c in cached.values()}):
        by_ref = {r["ref"]: r for r in stdb.sql(f"SELECT * FROM risk_finding WHERE subject = {_lit(src)}")
                  if r.get("status") != "dismissed"}
        for line_id, c in cached.items():
            if c["source_run_id"] == src and (f := by_ref.get(f"{src}:{c['source_line_id']}")):
                findings.append(_finding(f"{run_id}:{line_id}", f))
        summary = summary or (stdb.sql(f"SELECT summary FROM risk_analysis WHERE id = {_lit(run_analysis_id(src))}") or [{}])[0].get("summary", "")
    if not findings:
        return 0
    try:
        stdb.call("request_risk_analysis", {"id": aid, "scope": "run", "subject": run_id, "input_json": ""})
        stdb.call("claim_analysis", {"id": aid, "model": "demo"})
        stdb.call("ingest_findings", {"id": aid, "summary": summary, "findings": findings, "input_tokens": 0, "output_tokens": 0})
    except ReducerError as e:
        log.warning("run %s: could not store the demo risk findings: %s", run_id, e)
        return 0
    return len(findings)


def cached_lines(stdb: Stdb, run_id: str) -> int:
    """How many lines of the run the module put into the line cache."""
    return len(stdb.sql(f"SELECT * FROM line_cache WHERE run_id = {_lit(run_id)}"))


def describe(ds: dict, today: date) -> dict[str, Any]:
    steps = plan(ds, today)
    per_stage: dict[str, int] = {}
    for stage, _b, _ids, n in steps:
        per_stage[stage] = per_stage.get(stage, 0) + n
    return {"lines": len(ds["lines"]), "queries": len(steps), "rows_per_stage": per_stage}


# ---------------------------------------------------------------- loaded automatically by `serve`

def default_dir() -> Path:
    return Path(os.environ.get("SOURCER_DEMO_DIR", "").strip() or Path(__file__).resolve().parents[2] / "demo")


def run_id_of(path: Path) -> str:
    return PREFIX + path.stem.lower().replace("_", "-")


def ensure_loaded(stdb: Stdb, ttl_s: int, directory: Path | None = None) -> tuple[list[str], bool]:
    """Load every dataset of the demo directory that is missing from the database or whose cache entries are more
    than half of the cache lifetime old (they would soon stop answering). A first load is always done; a reload
    (changed file, or cache entries half as old as the cache lifetime) waits until no run is queued: a run that is
    planned while the demo run is deleted would not find its lines. Running runs do not depend on the demo run.
    Returns the run ids loaded and whether a reload is still waiting."""
    directory = directory or default_dir()
    if ttl_s <= 0 or not directory.is_dir():
        return [], False
    loaded, waiting = [], False
    for path in sorted(directory.glob("*.json")):
        run_id = run_id_of(path)
        try:
            ds = read(str(path))
            exists = stdb.sql(f"SELECT note FROM run WHERE run_id = {_lit(run_id)}")
            rows = stdb.sql(f"SELECT cached_at FROM line_cache WHERE run_id = {_lit(run_id)}")
            oldest = max((time.time() - int(r["cached_at"]) / 1e6 for r in rows), default=None)
            current = exists and str(exists[0].get("note", "")).endswith(version(ds))
            if current and oldest is not None and oldest < ttl_s / 2:
                continue
            if exists and stdb.sql("SELECT run_id FROM run WHERE status = 'queued'"):
                log.info("demo run %s needs reloading, waiting for the queued runs to start", run_id)
                waiting = True
                continue
            written = upload(ds, stdb, run_id, replace=bool(exists))
            log.info("demo run %s loaded: %d queries, %d rows, %d risk findings, %d lines cached", run_id,
                     written["queries"], written["rows"], written["findings"], cached_lines(stdb, run_id))
            loaded.append(run_id)
        except Exception as e:                           # noqa: BLE001 - a bad demo file must not stop the worker
            log.error("demo dataset %s could not be loaded: %s", path.name, e)
            waiting = True
    return loaded, waiting


def start_autoload(stdb: Stdb, ttl_s: int) -> threading.Thread | None:
    """Keep the demo datasets loaded while the worker serves (SOURCER_DEMO=0 turns it off)."""
    if os.environ.get("SOURCER_DEMO", "1").strip() == "0" or ttl_s <= 0:
        return None

    def loop() -> None:
        while True:
            waiting = False
            try:
                _, waiting = ensure_loaded(stdb, ttl_s)
            except Exception:                            # noqa: BLE001
                log.exception("demo autoload failed")
                waiting = True
            time.sleep(RETRY_S if waiting else CHECK_EVERY_S)

    t = threading.Thread(target=loop, name="demo-autoload", daemon=True)
    t.start()
    return t


# ---------------------------------------------------------------- a demo board uploaded: performed like a real run

# Relative length of each stage query on a real run: `perform` shares the run time out in these proportions.
# Search, read and extract queries carry no rows of their own, the others (INGEST) write rows.
DEFAULT_SECONDS = 10.0
HEAD_SHARE = 0.2                # share of the run time until the first batch of every shard is identified
SECONDS = {"S0": 0.3, "T0": 2.0, "S1A": 3.5, "S1": 1.2, "S2": 1.0, "XG": 0.6, "S1G": 4.0, "S2G": 1.6, "S3R": 5.0, "S3": 1.4,
           "S4": 1.0, "S3BR": 4.0, "S3B": 1.4, "S5S": 1.0, "S5P": 5.0, "S5X": 4.0, "S5": 1.6, "S6C": 1.0, "S6R": 4.0,
           "S6": 1.4, "S6V": 1.0, "S8R": 3.0, "S8": 1.2}
TAGS = {"S0": "seed", "T0": "transit", "S1A": "s1a", "S1": "prelim", "S2": "candidates", "XG": "generic", "S1G": "generic_raw",
        "S2G": "generic_cands", "S3R": "offers_raw", "S3": "offers", "S4": "verdict", "S3BR": "broker_raw", "S3B": "broker",
        "S5S": "alt_seed", "S5P": "alt_pages", "S5X": "alt_extract", "S5": "alternatives", "S6C": "alt_candidates",
        "S6R": "alt_offers_raw", "S6": "alt_offers", "S6V": "alt_verdict", "S8R": "refresh_raw", "S8": "checks"}
INGEST = ("S0", "S1", "S3", "S4", "S3B", "S5", "S6", "S6V", "S8")


def batch_steps(ids: list[int], kind: dict[int, str], has: dict[int, set[str]], batch: int) -> list[tuple[str, list[int], int]]:
    """Stage queries of one batch of lines in the order the pipeline runs them: (stage, line ids, batch number)."""
    gen = [i for i in ids if kind[i] == "generic"]
    mpn = [i for i in ids if kind[i] != "generic"]
    out: list[tuple[str, list[int], int]] = []
    if mpn:
        out.append(("S1A", mpn, batch))
    if gen:
        out += [("XG", gen, batch), ("S1G", gen, batch)]
    out.append(("S1", ids, batch))
    if mpn:
        out.append(("S2", mpn, batch))
    if gen:
        out.append(("S2G", gen, batch))
    out += [("S3R", ids, batch), ("S3", ids, batch), ("S4", ids, batch)]
    brokers = [i for i in ids if "S3B" in has[i]]
    if brokers:
        out += [("S3BR", brokers, batch), ("S3B", brokers, batch), ("S4", brokers, batch + 1000)]
    alts = [i for i in ids if "S5" in has[i]]
    if alts:
        out += [("S5S", alts, batch), ("S5P", alts, batch), ("S5X", alts, batch), ("S5", alts, batch),
                ("S6C", alts, batch), ("S6R", alts, batch), ("S6", alts, batch), ("S6V", alts, batch)]
    return out


def board(queue: RunQueue, run_id: str, lines: list[dict], cached_ids: list[int]) -> dict | None:
    """The demo dataset a queued run is an upload of, with its line ids and rows renumbered to the run's lines; None
    unless every line of the run is cached from one demo run (cache.whole_demo_only) and the lines match one to one."""
    rows = queue.s.sql(f"SELECT * FROM cached_line WHERE run_id = {_lit(run_id)}")
    sources = {str(r["source_run_id"]) for r in rows}
    if len(sources) != 1 or not next(iter(sources)).startswith(PREFIX) or {int(r["line_id"]) for r in rows} != {int(x["line_id"]) for x in lines}:
        return None
    src = next(iter(sources))
    directory = default_dir()
    path = next((p for p in sorted(directory.glob("*.json")) if run_id_of(p) == src), None) if directory.is_dir() else None
    if path is None:
        return None
    ds = read(str(path))
    want = {(l["kind"], l["mpn"].strip().lower()): l for l in lines}
    if len(want) != len(ds["lines"]):
        return None
    out = dict(ds, lines=[])
    for dl in ds["lines"]:
        req = want.get((dl["kind"], dl["mpn"].strip().lower()))
        if req is None:
            return None
        new = int(req["line_id"])
        out["lines"].append({**dl, "line_id": new, "mpn": req["mpn"], "qty_per_board": req["qty_per_board"],
                             "description": req.get("description"), "ref_price_usd": req.get("ref_price_usd"),
                             "stages": {st: [{**r, "line_id": new} for r in rows_] for st, rows_ in (dl.get("stages") or {}).items()}})
    return out


def perform(run_id: str, ds: dict, shards: list[dict], stdb: Stdb, batch_lines: int, stop: threading.Event) -> list[str]:
    """Play the dataset into a claimed run the way the pipeline would write it: one thread per shard, every stage query
    announced (`begin_query`), held for a share of the run time, then closed with its rows. Nothing is queried.
    Every shard takes SOURCER_DEMO_SECONDS (default 10), the first HEAD_SHARE of it for reading the BOM and identifying
    the first batch (lines with alternatives are put first, so the obsolete parts show up then). Returns the labels of
    shards that failed."""
    total = float(os.environ.get("SOURCER_DEMO_SECONDS", "").strip() or DEFAULT_SECONDS)
    today = datetime.now(timezone.utc).date()
    by_id = {l["line_id"]: l for l in ds["lines"]}
    failed: list[str] = []

    def play(spec: dict) -> None:
        label, key = spec["label"], spec["key_label"]
        ids = [int(i) for i in spec["line_ids"]]
        ids.sort(key=lambda i: "S5" not in (by_id[i].get("stages") or {}))        # stable: lines with alternatives first
        r = rng(run_id, label)
        writer = RunWriter(stdb, run_id, label, key)
        kind = {i: by_id[i]["kind"] for i in ids}
        has = {i: {s for s, rows in (by_id[i].get("stages") or {}).items() if rows} for i in ids}

        steps: list[tuple[str, list[int], int]] = [("S0", ids, 0), ("T0", ids, 0)]
        for b in range(0, len(ids), batch_lines):
            steps += batch_steps(ids[b:b + batch_lines], kind, has, b // batch_lines + 1)
        checked = [i for i in ids if "S8" in has[i]]
        if checked:
            steps += [("S8R", checked, 0), ("S8", checked, 0)]
        weights = [SECONDS[st] * r.uniform(0.8, 1.2) for st, _, _ in steps]
        head = next(i for i, (st, _, _) in enumerate(steps) if st == "S1") + 1      # up to the first identification
        head_t = total * HEAD_SHARE * r.uniform(0.85, 1.25)
        scale = [head_t / sum(weights[:head]) if i < head else (total - head_t) / sum(weights[head:]) for i in range(len(steps))]
        t0 = time.monotonic()
        due = 0.0
        try:
            for (stage, line_ids, batch), w, k in zip(steps, weights, scale):
                if stop.is_set():
                    raise RuntimeError("stopped")
                qk = writer.begin(stage, batch, 1, line_ids, TAGS[stage], f"{run_id} {label} {stage} {batch}")
                due += w * k
                stop.wait(max(0.0, t0 + due - time.monotonic()))
                rid = f"r{r.randint(1000, 9999)}{r.randint(10, 99)}"
                sub = {"lines": [by_id[i] for i in line_ids]}
                rows = seed_rows(sub) if stage == "S0" else rows_of(sub, stage, line_ids, today)
                ms = int(w * k * 1000)
                if stage in INGEST:
                    writer.page(qk, stage, map_rows(stage, rows), total_rows=len(rows), result_set_id=rid, duration_ms=ms)
                else:
                    writer.done(qk, rid, total_rows=max(len(line_ids) * r.randint(2, 9), 1), duration_ms=ms)
            writer.finish("done")
            log.info("demo run=%s shard=%s key=%s: %d queries in %.1f s", run_id, label, key, len(steps), time.monotonic() - t0)
        except Exception as e:                           # noqa: BLE001 - other shards go on
            log.error("demo run=%s shard=%s failed: %s", run_id, label, e)
            failed.append(label)
            try:
                writer.finish("failed", str(e)[:300])
            except Exception:                            # noqa: BLE001
                pass

    threads = [threading.Thread(target=play, args=(sp,), name=f"demo-{run_id}-{sp['label']}", daemon=True) for sp in shards]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return failed


def rng(*key):
    import random
    return random.Random(" ".join(str(k) for k in key))
