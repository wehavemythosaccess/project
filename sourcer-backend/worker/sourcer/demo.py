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
                     str(ds.get("destination", "FI")), [shard], str(ds.get("note", "demo data")))
    writer = RunWriter(stdb, run_id, SHARD, KEY_LABEL)
    written = {"queries": 0, "rows": 0}
    try:
        for stage, batch, line_ids, _ in plan(ds, today):
            rows = seed_rows(ds) if stage == "S0" else rows_of(ds, stage, line_ids, today)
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


def ensure_loaded(stdb: Stdb, ttl_s: int, directory: Path | None = None) -> list[str]:
    """Load every dataset of the demo directory that is missing from the database or whose cache entries are more
    than half of the cache lifetime old (they would soon stop answering). Nothing is reloaded while a run is queued
    or running: a reload deletes the run that the lines of those runs are replayed from. Returns the run ids loaded."""
    directory = directory or default_dir()
    if ttl_s <= 0 or not directory.is_dir():
        return []
    loaded = []
    for path in sorted(directory.glob("*.json")):
        run_id = run_id_of(path)
        try:
            ds = read(str(path))
            exists = stdb.sql(f"SELECT run_id FROM run WHERE run_id = {_lit(run_id)}")
            rows = stdb.sql(f"SELECT cached_at FROM line_cache WHERE run_id = {_lit(run_id)}")
            oldest = max((time.time() - int(r["cached_at"]) / 1e6 for r in rows), default=None)
            if exists and oldest is not None and oldest < ttl_s / 2:
                continue
            if stdb.sql("SELECT run_id FROM run WHERE status = 'queued'") or stdb.sql("SELECT run_id FROM run WHERE status = 'running'"):
                log.info("demo run %s needs loading, waiting for the queue to empty", run_id)
                continue
            written = upload(ds, stdb, run_id, replace=bool(exists))
            log.info("demo run %s loaded: %d queries, %d rows, %d risk findings, %d lines cached", run_id,
                     written["queries"], written["rows"], written["findings"], cached_lines(stdb, run_id))
            loaded.append(run_id)
        except Exception as e:                           # noqa: BLE001 - a bad demo file must not stop the worker
            log.error("demo dataset %s could not be loaded: %s", path.name, e)
    return loaded


def start_autoload(stdb: Stdb, ttl_s: int) -> threading.Thread | None:
    """Keep the demo datasets loaded while the worker serves (SOURCER_DEMO=0 turns it off)."""
    if os.environ.get("SOURCER_DEMO", "1").strip() == "0" or ttl_s <= 0:
        return None

    def loop() -> None:
        while True:
            try:
                ensure_loaded(stdb, ttl_s)
            except Exception:                            # noqa: BLE001
                log.exception("demo autoload failed")
            time.sleep(CHECK_EVERY_S)

    t = threading.Thread(target=loop, name="demo-autoload", daemon=True)
    t.start()
    return t
