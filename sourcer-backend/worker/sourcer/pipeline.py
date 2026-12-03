"""Chain of SQL stages for one shard of a run, and the fan-out of a run into shards (one thread each)."""
from __future__ import annotations

import hashlib
import logging
import threading
import time
from typing import NamedTuple

from .config import Config
from .keenable import KeenableError, side_sets_from_notes
from .mappers import map_rows
from .pool import KeyPool
from .stages import STAGES, render, seed_values, template_exists
from .stdb import RunWriter, Stdb

log = logging.getLogger("sourcer.pipeline")

COST_USD = 0.10                 # one successful query
RETRY_PAUSE_S = 5.0             # pause before retrying after a rate-limit refusal on a single-key pool
SECOND_PASS_BATCH = 1000        # batch number offset of the second S4 (keeps its query key unique)
STOPPED = "worker stopped"
EMPTY_FROM = "produced 0 rows"     # server error of a SEM_* stage whose input came out empty
BROKER_VERDICTS = {"UNAVAILABLE", "NO_PRICE", "NO_DATA"}


class StageFailed(Exception):
    """A stage failed for good; the shard is finished as failed."""


class Outcome(NamedTuple):
    result_set_id: str
    total_rows: int | None
    rows: list[dict] | None     # only filled for collect queries
    degraded: bool
    side_sets: tuple[str, ...] = ()   # result sets the server stored besides this one (S5P: the search pages)


# ---------------------------------------------------------------- shards

def shard_label(i: int) -> str:
    """0 -> A, 1 -> B, ... 25 -> Z, 26 -> AA."""
    i += 1
    out = ""
    while i:
        i, r = divmod(i - 1, 26)
        out = chr(65 + r) + out
    return out


def make_shards(lines: list[dict], labels: list[str], max_shards: int = 0) -> list[dict]:
    """Round-robin split into one shard per key label (fewer shards when there are fewer lines than keys,
    at most `max_shards` when that is set)."""
    n = min(len(labels), len(lines), max_shards or len(labels))
    return [{"label": shard_label(i), "key_label": labels[i], "line_ids": [x["line_id"] for x in lines[i::n]]}
            for i in range(n)]


_finished: set[tuple[str, str]] = set()
_finished_lock = threading.Lock()


def _finish_once(writer: RunWriter, run_id: str, label: str, status: str, error: str | None = None) -> None:
    with _finished_lock:
        if (run_id, label) in _finished:
            return
        _finished.add((run_id, label))
    try:
        writer.finish(status, error)
    except Exception as e:                     # noqa: BLE001 - nothing more can be done here
        log.error("run=%s shard=%s could not be finished: %s", run_id, label, e)


def abort_shards(run_id: str, shards: list[dict], stdb: Stdb, error: str = STOPPED) -> None:
    """Finish every shard of the run that is not finished yet as failed."""
    for spec in shards:
        _finish_once(RunWriter(stdb, run_id, spec["label"], spec["key_label"]), run_id, spec["label"],
                     "failed", error)


# ---------------------------------------------------------------- run

def run(run_id: str, lines: list[dict], pool: KeyPool, stdb: Stdb, cfg: Config,
        stop: threading.Event | None = None) -> list[str]:
    """Run all shards in threads and wait. Returns the labels of the shards that failed."""
    stop = stop or threading.Event()
    shards = make_shards(lines, pool.labels, cfg.max_shards)
    by_id = {x["line_id"]: x for x in lines}
    failed: list[str] = []

    def target(spec: dict) -> None:
        shard_lines = [by_id[i] for i in spec["line_ids"]]
        if not run_shard(run_id, spec["label"], shard_lines, spec["key_label"], pool, stdb, cfg, stop=stop):
            failed.append(spec["label"])

    threads = [threading.Thread(target=target, args=(s,), name=f"shard-{s['label']}", daemon=True)
               for s in shards]
    for t in threads:
        t.start()
    try:
        for t in threads:
            while t.is_alive():
                t.join(0.5)
    except KeyboardInterrupt:
        stop.set()
        deadline = time.monotonic() + 20
        for t in threads:
            t.join(max(0.0, deadline - time.monotonic()))
        abort_shards(run_id, shards, stdb)
        raise
    return failed


def run_shard(run_id: str, shard_label: str, lines: list[dict], key_label: str,
              pool: KeyPool, stdb: Stdb, cfg: Config, stop: threading.Event | None = None) -> bool:
    """Run the chain for one shard and finish it. Never raises; returns True when the shard is done."""
    writer = RunWriter(stdb, run_id, shard_label, key_label)
    try:
        _Shard(run_id, shard_label, lines, key_label, pool, stdb, cfg, stop or threading.Event()).chain()
    except StageFailed as e:
        log.error("run=%s shard=%s key=%s failed: %s", run_id, shard_label, key_label, e)
        _finish_once(writer, run_id, shard_label, "failed", str(e))
        return False
    except Exception as e:                     # noqa: BLE001 - a shard must not take the others down
        log.exception("run=%s shard=%s key=%s crashed", run_id, shard_label, key_label)
        _finish_once(writer, run_id, shard_label, "failed", f"{type(e).__name__}: {e}")
        return False
    _finish_once(writer, run_id, shard_label, "done")
    return True


# ---------------------------------------------------------------- the chain

class _Shard:
    def __init__(self, run_id, label, lines, key_label, pool, stdb, cfg, stop):
        self.run_id, self.label, self.lines = run_id, label, lines
        self.key_label, self.pool, self.stdb, self.cfg, self.stop = key_label, pool, stdb, cfg, stop
        self.line_ids = [x["line_id"] for x in lines]
        self.ids: dict[str, str] = {"anchor": cfg.anchor_result_set}    # logical name -> result set id
        self._writers: dict[str, RunWriter] = {}
        self._prior: list[dict] = []          # query rows of an earlier attempt at this shard (resume)

    # -- the chain
    def chain(self) -> None:
        ids = self.ids
        self.load_prior()
        self.stage("S0", "seed", batch=0)
        self.stage("T0", "transit", batch=0)
        seed_all = ids["seed"]
        step = self.cfg.batch_lines
        batches = [self.lines[i:i + step] for i in range(0, len(self.lines), step)]
        offer_sets: list[str] = []          # final offers of each batch (and of its alternatives)
        verdict_sets: list[str] = []
        for b, chunk in enumerate(batches, start=1):
            chunk_ids = [x["line_id"] for x in chunk]
            if len(batches) == 1:
                ids["seed"] = seed_all
            else:
                ids["seed"] = self.query("XS", "seed", f"SELECT * FROM {seed_all} WHERE line_id IN "
                                         f"({', '.join(str(i) for i in chunk_ids)})", batch=b, line_ids=chunk_ids)
            kw = {"batch": b, "line_ids": chunk_ids}
            self.stage("S1A", "s1a", **kw)
            self.stage("S1", "prelim", **kw)
            self.stage("S2", "candidates", **kw)
            self.stage("S3R", "offers_raw", **kw)
            self.stage("S3", "offers", **kw)
            self.stage("S4", "verdict", **kw)
            batch_offers, batch_verdict = ids["offers"], ids["verdict"]

            # broker branch: lines with no usable standard answer
            rows = self.query("XV", "verdict_rows", f"SELECT line_id, verdict FROM {ids['verdict']}",
                              collect=True, **kw)
            if any(r.get("verdict") in BROKER_VERDICTS for r in rows) and self.stage("S3BR", "broker_raw", **kw):
                self.stage("S3B", "offers_b", over={"offers_raw": ids["broker_raw"]}, **kw)
                ids["offers_s3"], ids["offers_s3b"] = ids["offers"], ids["offers_b"]
                ids["offers"] = batch_offers = self.merge([ids["offers_s3"], ids["offers_s3b"]], "XM",
                                                          "offers_union", **kw)
                self.stage("S4", "verdict", batch=b + SECOND_PASS_BATCH, line_ids=chunk_ids)
                batch_verdict = ids["verdict"]
            offer_sets.append(batch_offers)
            verdict_sets.append(batch_verdict)

            # alternatives branch: S5S decides in SQL (verdict and lifecycle) which lines get one
            seed_out = self.stage("S5S", "alt_seed", **kw)
            if not seed_out.total_rows:          # no line needs an alternative (and a 0-row set cannot be queried)
                continue
            pages = self.stage("S5P", "alt_pages_found", **kw)
            if not pages.side_sets:
                raise StageFailed("S5P: the server named no result set with the stored search pages in its notes")
            ids["alt_pages"] = pages.side_sets[0]       # S5X reads the stored pages, not S5P's own rows
            self.stage("S5X", "alt_extract", **kw)
            alts = self.stage("S5", "alternatives", **kw)
            if alts.total_rows == 0:
                continue
            self.stage("S6C", "alt_candidates", **kw)
            try:
                self.stage("S6R", "alt_offers_raw", over={"candidates": ids["alt_candidates"]}, **kw)
            except StageFailed as e:
                if EMPTY_FROM not in str(e):
                    raise
                # no page about any alternative survived the part number filter: nothing to price
                log.warning("run=%s shard=%s batch=%d: no pages for the alternatives, S6 and S6V skipped",
                            self.run_id, self.label, b)
                continue
            self.stage("S6", "alt_offers", over={"offers_raw": ids["alt_offers_raw"],
                                                 "candidates": ids["alt_candidates"]}, **kw)
            self.stage("S6V", "alt_verdict", over={"offers": ids["alt_offers"]}, **kw)
            offer_sets.append(ids["alt_offers"])
            verdict_sets.append(ids["alt_verdict"])

        # refresh the offers behind the best answers of every line
        ids["offers"] = self.merge(offer_sets, "XMO", "offers_all", batch=0, line_ids=self.line_ids)
        ids["verdict"] = self.merge(verdict_sets, "XMV", "verdict_all", batch=0, line_ids=self.line_ids)
        picks = self.query("XP", "picks", PICKS_SQL.format(offers=ids["offers"], verdict=ids["verdict"]),
                           batch=0, line_ids=self.line_ids, rows_out=True)
        if picks.total_rows != 0 and self.stage("S8R", "refresh_raw", batch=0):
            self.stage("S8", "checks", batch=0)

    # -- stage helpers
    def stage(self, name: str, out: str, *, batch: int, line_ids: list[int] | None = None,
              over: dict[str, str] | None = None) -> Outcome | None:
        """Render a stage from the ids so far (plus overrides), execute it, store its result set id as `out`.
        Returns None, with a warning, when the stage's template file does not exist (the stage is skipped)."""
        st = STAGES[name]
        if not template_exists(name):
            log.warning("run=%s shard=%s stage=%s skipped: template %s does not exist", self.run_id, self.label,
                        name, st.template)
            return None
        params = {"build_qty": self.cfg.build_qty}
        if name == "S0":
            params["values"] = seed_values(self.lines)
        sql = render(name, {**self.ids, **(over or {})}, params)
        res = self.execute(name, sql, batch=batch, line_ids=line_ids or self.line_ids, tag=out,
                           mode="ingest" if st.ingest else "done", order_by=st.order_by)
        self.ids[out] = res.result_set_id
        return res

    def query(self, name: str, out: str, sql: str, *, batch: int, line_ids: list[int],
              collect: bool = False, rows_out: bool = False):
        """Helper query (stage name starts with X). Returns the rows (collect), the Outcome (rows_out),
        else the result set id. Stores the id as `out`."""
        res = self.execute(name, sql, batch=batch, line_ids=line_ids, tag=out,
                           mode="collect" if collect else "done", order_by="line_id")
        self.ids[out] = res.result_set_id
        if collect:
            return res.rows
        return res if rows_out else res.result_set_id

    def merge(self, set_ids: list[str], name: str, out: str, *, batch: int, line_ids: list[int]) -> str:
        """Result set id holding the union of the given sets (the only one is returned as it is)."""
        unique = list(dict.fromkeys(set_ids))
        if len(unique) == 1:
            return unique[0]
        sql = " UNION ALL BY NAME ".join(f"SELECT * FROM {i}" for i in unique)
        return self.query(name, out, sql, batch=batch, line_ids=line_ids)

    # -- resume: a query that finished earlier in this run with the same SQL is not run (and paid) again
    def load_prior(self) -> None:
        try:
            self._prior = self.stdb.sql("SELECT * FROM query WHERE run_id = '%s' AND shard_label = '%s'"
                                        % (self.run_id.replace("'", "''"), self.label.replace("'", "''")))
        except Exception as e:                    # noqa: BLE001 - resuming is an optimisation
            log.warning("run=%s shard=%s could not read earlier queries: %s", self.run_id, self.label, e)
        if self._prior:
            log.info("run=%s shard=%s resuming: %d earlier queries found", self.run_id, self.label,
                     len(self._prior))

    def _reusable(self, stage: str, batch: int, sql: str) -> dict | None:
        sha = hashlib.sha256(sql.encode()).hexdigest()[:16]
        for q in self._prior:
            if (q["stage"] == stage and q["batch"] == batch and q["sql_sha"] == sha and q["status"] == "done"
                    and q.get("result_set_id")):
                return q
        return None

    def _first_attempt(self, stage: str, batch: int) -> int:
        """Attempt numbers continue after those of an earlier attempt, so that a query key is never reused."""
        used = [q["attempt"] for q in self._prior if q["stage"] == stage and q["batch"] == batch]
        return max(used, default=0) + 1

    # -- execution of one query with retries
    def _writer(self, label: str) -> RunWriter:
        if label not in self._writers:
            self._writers[label] = RunWriter(self.stdb, self.run_id, self.label, label)
        return self._writers[label]

    def _next_label(self, label: str) -> str:
        labels = self.pool.labels
        return labels[(labels.index(label) + 1) % len(labels)] if label in labels else label

    def execute(self, stage: str, sql: str, *, batch: int, line_ids: list[int], tag: str, mode: str,
                order_by: str | None = None) -> Outcome:
        """mode: 'ingest' (rows go to the database), 'done' (intermediate), 'collect' (rows read back)."""
        label = self.key_label
        timeouts = 0
        if mode != "collect":
            old = self._reusable(stage, batch, sql)
            if old:
                log.info("run=%s shard=%s stage=%s reused result_set=%s of %s", self.run_id, self.label, stage,
                         old["result_set_id"], old["query_key"])
                return Outcome(old["result_set_id"], old.get("total_rows"), None, False,
                               tuple(side_sets_from_notes(old.get("notes") or [], old["result_set_id"])))
        first = self._first_attempt(stage, batch)
        for attempt in range(first, first + self.cfg.max_attempts):
            if self.stop.is_set():
                raise StageFailed(STOPPED)
            writer = self._writer(label)
            qk = writer.begin(stage, batch, attempt, line_ids, tag, sql)
            t0 = time.monotonic()
            try:
                res = self._attempt(writer, qk, label, stage, sql, mode, order_by)
            except KeenableError as e:
                ms = int((time.monotonic() - t0) * 1000)
                message = getattr(e, "message", None) or str(e)
                self._fail(writer, qk, message, ms)
                rate_limited = e.status in (429, 503)
                timed_out = e.status is None
                if timed_out:
                    timeouts += 1           # the abandoned query may have been charged: retry only once
                if not e.retryable or attempt >= first + self.cfg.max_attempts - 1 or (timed_out and timeouts > 1):
                    raise StageFailed(f"{stage} failed: {message}") from e
                if rate_limited:
                    other = self._next_label(label)
                    if other == label:
                        self.stop.wait(RETRY_PAUSE_S)
                    label = other
                log.warning("run=%s shard=%s stage=%s attempt=%d failed (%s), retrying on %s", self.run_id,
                            self.label, stage, attempt, message, label)
                continue
            except StageFailed:
                raise
            except Exception as e:          # noqa: BLE001 - mapping or database errors
                self._fail(writer, qk, f"{type(e).__name__}: {e}", int((time.monotonic() - t0) * 1000))
                raise StageFailed(f"{stage} failed: {type(e).__name__}: {e}") from e
            log.info("run=%s shard=%s key=%s stage=%s seconds=%.1f rows=%s result_set=%s%s", self.run_id,
                     self.label, label, stage, time.monotonic() - t0, res.total_rows, res.result_set_id,
                     " degraded" if res.degraded else "")
            return res
        raise StageFailed(f"{stage} failed")      # max_attempts < 1, not reachable with Config defaults

    def _fail(self, writer: RunWriter, qk: str, error: str, ms: int) -> None:
        try:
            writer.fail(qk, error, duration_ms=ms)
        except Exception as e:                    # noqa: BLE001
            log.error("run=%s shard=%s could not record failure: %s", self.run_id, self.label, e)

    def _attempt(self, writer, qk, label, stage, sql, mode, order_by) -> Outcome:
        client = self.pool.client(label)
        with self.pool.slot(label):
            mark = [client.ok_count]

            def take() -> tuple[int, float]:
                """Queries made by this thread since the last call: (count, cost). Probes and pages count."""
                n = client.ok_count - mark[0]
                mark[0] += n
                return n, round(n * COST_USD, 2)

            res = client.select(sql)
            complete = res.rows is not None and not res.preview_only
            rows = None
            if mode == "ingest":
                self._ingest(writer, qk, client, stage, res, order_by, take)
            else:
                if mode == "collect":
                    rows = res.rows if complete else [r for _, page, _ in client.fetch_all(
                        res.result_set_id, order_by or "line_id", total_rows=res.total_rows) for r in page]
                total = res.total_rows if res.total_rows is not None else (len(res.rows) if complete else None)
                n, cost = take()
                writer.done(qk, res.result_set_id, total, res.duration_ms, res.notes, cost, n)
        total = res.total_rows if res.total_rows is not None else (len(rows) if rows is not None else None)
        return Outcome(res.result_set_id, total, rows, res.degraded, tuple(res.side_result_sets))

    def _ingest(self, writer, qk, client, stage, res, order_by, take) -> None:
        def send(page_no, offset, rows, page_rs, is_last):
            n, cost = take()
            writer.page(qk, stage, map_rows(stage, rows), page_no=page_no, offset=offset, is_last=is_last,
                        total_rows=res.total_rows, result_set_id=res.result_set_id,
                        page_result_set_id=page_rs, preview_only=res.preview_only,
                        notes=res.notes if page_no == 0 else [], duration_ms=res.duration_ms if page_no == 0 else None,
                        cost_usd=cost, n_queries=n)

        if res.rows is not None and not res.preview_only:
            send(0, 0, res.rows, "", True)
            return
        if not order_by:
            raise StageFailed(f"{stage}: preview-only result and the stage has no order_by")
        prev = None                  # hold one page back so that the last one can be flagged
        n = 0
        for offset, rows, page_rs in client.fetch_all(res.result_set_id, order_by, total_rows=res.total_rows):
            if prev is not None:
                send(*prev, False)
            prev = (n, offset, rows, page_rs)
            n += 1
        if prev is None:
            send(0, 0, [], "", True)
        else:
            send(*prev, True)


# Offers behind the best answers of each line: eta_standard_url, eta_overall_url and best_auth_url.
PICKS_SQL = """SELECT DISTINCT o.line_id AS line_id, o.search_mpn AS search_mpn, o.role AS role, o.url AS url,
  o.distributor AS distributor, o.stock_n AS prev_stock_n, o.unit_price_at_need AS prev_unit_price
FROM {offers} o
JOIN {verdict} v ON o.line_id = v.line_id AND o.role = v.role AND o.search_mpn = v.mpn
WHERE o.url IS NOT NULL AND o.url IN (v.eta_standard_url, v.eta_overall_url, v.best_auth_url)"""
