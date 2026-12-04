"""Alternatives on request: only the alternatives phase (S5S ... S6V) for lines of a finished run.

The run owner asks with the module reducer `request_alternatives`; `serve` claims the request (`claim_alternatives`),
runs this, and ends it with `finish_alternatives` (CONTRACT.md, "Alternatives on request"). No identification or
pricing query is made for the lines: S5S reads their stored S4 verdicts, prelims and seed rows, which the worker
writes into the SQL as VALUES (over the anchor result set, like S0). Those rows come from the database rather than
from the run's result sets, because lines answered from the line cache have no result sets in this run.
"""
from __future__ import annotations

import json
import logging
import threading

from .config import Config
from .pipeline import STOPPED, StageFailed, _Shard
from .pool import KeyPool
from .stages import _lit_num, _lit_str
from .stdb import Stdb, _lit

log = logging.getLogger("sourcer.alternatives")

ALT_BATCH = 10_000_000      # batch numbers of the pass: ALT_BATCH + b. The same for every pass of a run, so that a
#                             pass asked again after a failure reuses the queries that finished with the same SQL.


def _one(anchor: str) -> str:
    return f"CROSS JOIN (SELECT 1 AS x FROM {anchor} LIMIT 1) AS one"


def seed_sql(lines: list[dict], anchor: str) -> str:
    """{{seed}} of a batch (S6V reads line_id and ref_price_usd): the lines' bom_line rows as VALUES."""
    rows = ", ".join(f"({_lit_num(x['line_id'], 'int')}, {_lit_str(x.get('mpn'))}, "
                     f"{_lit_num(x.get('qty_per_board') or 1, 'int')}, {_lit_str(x.get('description'))}, "
                     f"{_lit_num(x.get('ref_price_usd'), 'double')}, {_lit_str(x.get('kind') or 'mpn')})"
                     for x in lines)
    return ("(SELECT CAST(b.line_id AS BIGINT) AS line_id, CAST(b.mpn AS VARCHAR) AS mpn, "
            "CAST(b.qty_per_board AS BIGINT) AS qty_per_board, CAST(b.description AS VARCHAR) AS description, "
            "CAST(b.ref_price_usd AS DOUBLE) AS ref_price_usd, CAST(b.kind AS VARCHAR) AS kind "
            f"FROM (VALUES {rows}) AS b(line_id, mpn, qty_per_board, description, ref_price_usd, kind) {_one(anchor)})")


def verdict_sql(rows: list[dict], anchor: str) -> str:
    """{{verdict}} of a batch: the S4 verdict rows (S5S reads line_id, role, mpn, verdict, need_qty)."""
    vals = ", ".join(f"({_lit_num(r['line_id'], 'int')}, {_lit_str(r.get('role'))}, {_lit_str(r.get('candidate_mpn'))}, "
                     f"{_lit_str(r.get('verdict'))}, {_lit_num(r.get('need_qty'), 'double')})" for r in rows)
    return ("(SELECT CAST(v.line_id AS BIGINT) AS line_id, CAST(v.role AS VARCHAR) AS role, CAST(v.mpn AS VARCHAR) AS mpn, "
            "CAST(v.verdict AS VARCHAR) AS verdict, CAST(v.need_qty AS DOUBLE) AS need_qty "
            f"FROM (VALUES {vals}) AS v(line_id, role, mpn, verdict, need_qty) {_one(anchor)})")


def prelim_sql(rows: list[dict], anchor: str) -> str:
    """{{prelim}} of a batch: the S1 rows (S5S reads bom_mpn, manufacturer, function, lifecycle, package, pins,
    body_mm; the last three and bom_mpn are kept in the row's extra_json)."""
    vals = []
    for r in rows:
        try:
            extra = json.loads(r.get("extra_json") or "{}")
        except ValueError:
            extra = {}
        extra = extra if isinstance(extra, dict) else {}
        try:
            pins = int(extra.get("pins"))
        except (TypeError, ValueError):
            pins = None
        vals.append(f"({_lit_num(r['line_id'], 'int')}, {_lit_str(extra.get('bom_mpn'))}, {_lit_str(r.get('manufacturer'))}, "
                    f"{_lit_str(r.get('func'))}, {_lit_str(r.get('lifecycle'))}, {_lit_str(r.get('pkg'))}, "
                    f"{_lit_num(pins, 'int')}, "
                    f"{_lit_str(None if extra.get('body_mm') is None else str(extra.get('body_mm')))})")
    return ("(SELECT CAST(p.line_id AS BIGINT) AS line_id, CAST(p.bom_mpn AS VARCHAR) AS bom_mpn, "
            "CAST(p.manufacturer AS VARCHAR) AS manufacturer, CAST(p.fn AS VARCHAR) AS \"function\", "
            "CAST(p.lifecycle AS VARCHAR) AS lifecycle, CAST(p.package AS VARCHAR) AS package, "
            "CAST(p.pins AS INTEGER) AS pins, CAST(p.body_mm AS VARCHAR) AS body_mm "
            f"FROM (VALUES {', '.join(vals)}) AS p(line_id, bom_mpn, manufacturer, fn, lifecycle, package, pins, body_mm) "
            f"{_one(anchor)})")


class _AltShard(_Shard):
    """The alternatives phase of one shard's requested lines. Queries are written under the shard that holds the
    lines, so the run's tables and its document show them like those of the run."""

    def __init__(self, run_id, label, lines, key_label, pool, stdb, cfg, stop, verdicts, prelims):
        super().__init__(run_id, label, lines, key_label, pool, stdb, cfg, stop)
        self.alt_scope = "all"
        self.verdicts, self.prelims = verdicts, prelims
        self.offer_sets, self.verdict_sets, self.final_verdicts = [], [], []

    def alternatives(self) -> list[str]:
        """Runs the pass; returns the failures as text (empty: everything ran)."""
        self.load_prior()
        # Only lines with an original S4 verdict and a prelim can be seeded (S5S joins the two).
        ready = [x for x in self.lines
                 if x["line_id"] in self.prelims and any(v.get("role") == "original" for v in self.verdicts.get(x["line_id"], []))]
        if not ready:
            log.info("run=%s shard=%s: no requested line has a verdict and a prelim, nothing to search", self.run_id,
                     self.label)
            return self.failures
        self.soft("T0", "transit", batch=0)      # S6 needs it; reused when this shard ran it with the same SQL
        step = self.cfg.batch_lines
        anchor = self.ids["anchor"]
        items = []
        for b, i in enumerate(range(0, len(ready), step), start=1):
            chunk = ready[i:i + step]
            ids = dict(self.ids)
            ids["seed"] = seed_sql(chunk, anchor)
            ids["verdict"] = verdict_sql([v for x in chunk for v in self.verdicts[x["line_id"]]], anchor)
            ids["prelim"] = prelim_sql([self.prelims[x["line_id"]] for x in chunk], anchor)
            items.append(((ALT_BATCH + b, chunk), ids))
        self._in_batches(self._alt_batch, items)
        if self.stop.is_set():
            raise StageFailed(STOPPED)
        return self.failures

    def _alt_batch(self, b: int, chunk: list[dict]) -> None:
        if "transit" not in self.ids:
            self.note_failure(b, "S6", "no transit table (T0 failed): alternatives are searched but not priced")
        self._phase(self.batch_alternatives, b, {"chunk_ids": [x["line_id"] for x in chunk], "prelim_ok": True})


def _rows(stdb: Stdb, table: str, run_id: str, extra: str = "") -> list[dict]:
    return stdb.sql(f"SELECT * FROM {table} WHERE run_id = {_lit(run_id)}{extra}")


def run_request(req: dict, run: dict, pool: KeyPool, stdb: Stdb, cfg: Config,
                stop: threading.Event | None = None) -> list[str]:
    """Run one claimed request (an alt_request row) of `run` (its run row). The lines are grouped by the shard that
    holds them, one thread per shard. Returns the failures as text (empty: the pass ran through)."""
    stop = stop or threading.Event()
    run_id = run["run_id"]
    wanted = {int(i) for i in req.get("line_ids") or []}
    lines = [x for x in _rows(stdb, "bom_line", run_id) if int(x["line_id"]) in wanted and x.get("kind") != "generic"]
    prelims = {int(p["line_id"]): p for p in _rows(stdb, "prelim", run_id)}
    verdicts: dict[int, list[dict]] = {}
    for v in _rows(stdb, "verdict", run_id, " AND stage = 'S4'"):
        verdicts.setdefault(int(v["line_id"]), []).append(v)
    keys = {r["label"]: r["key_label"] for r in _rows(stdb, "shard", run_id)}
    by_shard: dict[str, list[dict]] = {}
    for x in sorted(lines, key=lambda x: int(x["line_id"])):
        by_shard.setdefault(x["shard_label"], []).append(x)
    failures: list[str] = []

    def target(i: int, label: str, shard_lines: list[dict]) -> None:
        key = keys.get(label)
        key = key if key in pool.labels else pool.labels[i % len(pool.labels)]
        shard = _AltShard(run_id, label, shard_lines, key, pool, stdb, cfg, stop, verdicts, prelims)
        try:
            failures.extend(f"{label}: {f}" for f in shard.alternatives())
        except Exception as e:                  # noqa: BLE001 - a shard must not take the others down
            log.exception("run=%s alternatives shard=%s crashed", run_id, label)
            failures.append(f"{label}: {type(e).__name__}: {e}")

    threads = [threading.Thread(target=target, args=(i, label, xs), name=f"alts-{run_id}-{label}", daemon=True)
               for i, (label, xs) in enumerate(by_shard.items())]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    log.info("run=%s alternatives request %s: %d lines in %d shards, %d failures", run_id, req.get("id"), len(lines),
             len(by_shard), len(failures))
    return failures
