"""Chain of SQL stages for one shard of a run, and the fan-out of a run into shards (one thread each)."""
from __future__ import annotations

import hashlib
import json
import logging
import re
import threading
import time
from typing import NamedTuple

from . import resolve
from .config import Config
from .keenable import KeenableError, backoff_s, drops, side_sets_from_notes
from .mappers import map_rows
from .pool import KeyPool
from .stages import STAGES, destination_code, render, seed_values, template_exists
from .stdb import RunWriter, Stdb

log = logging.getLogger("sourcer.pipeline")

COST_USD = 0.10                 # one successful query
SWITCH_PAUSE_S = 2.0            # pause before a retry that goes to another key
SECOND_PASS_BATCH = 1000        # batch number offset of the second S4 (keeps its query key unique)
STOPPED = "worker stopped"
EMPTY_FROM = "produced 0 rows"     # server error of a SEM_* stage whose input came out empty
BROKER_VERDICTS = {"UNAVAILABLE", "NO_PRICE", "NO_DATA"}
PICK_URLS = ("eta_standard_url", "eta_overall_url", "best_auth_url")
SPLIT_STEP = 100_000            # batch number step of the halves a lossy stage is split into (see _Shard.split_stage)
SYNTH_BATCH = 9_000_000         # batch number of the NO_DATA verdicts written for lines that have none
GEN_PRELIM_BATCH = 8_000_000    # batch number offset of the prelim rows written for generic lines (stage S1)
# Intermediate stages of phase 2 and later that search, fetch or extract per row: when the server notes say per-row
# searches were skipped or the 2,000-row limit was hit (extraction timeouts are not), the stage is run again once for the two halves of its lines (never split further). The
# identification stages (S1A, S1G) are not in here: their lossy result is accepted (noted), so that identification
# finishes fast and offers start early.
LOSSY = ("S3R", "S3RA", "S3RB", "S3BR", "S3BRA", "S3BRB", "S5P", "S5X", "S6R", "S6RA", "S6RB", "S8R")
INTERMEDIATE = "done"           # mode of stages whose rows are never read: sent with show_preview, nothing read back


class StageFailed(Exception):
    """A stage failed for good; the shard is finished as failed."""


class Outcome(NamedTuple):
    result_set_id: str
    total_rows: int | None
    rows: list[dict] | None     # only filled for the verdict stages (small) and for collect queries
    degraded: bool
    side_sets: tuple[str, ...] = ()   # result sets the server stored besides this one (S5P: the search pages)
    lost: bool = False          # the notes say per-row searches were skipped or the 2,000-row limit was hit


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
        stop: threading.Event | None = None, shards: list[dict] | None = None) -> list[str]:
    """Run all shards in threads and wait. Returns the labels of the shards that failed. `shards` (label,
    key_label, line_ids) are those stored for a run that is resumed; else the lines are split over the keys."""
    stop = stop or threading.Event()
    shards = shards or make_shards(lines, pool.labels, cfg.max_shards)
    # one model call for the run: what each line's searches should look for (never fails the run, see resolve.py)
    lines = resolve.for_run(run_id, lines, shards, stdb, cfg.resolve_timeout_s, cfg.resolve)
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
    """Run the chain for one shard and finish it. Never raises; returns True when the shard is done.
    Whatever happens, a line that has no verdict at the end gets a NO_DATA verdict (with a note saying why)."""
    writer = RunWriter(stdb, run_id, shard_label, key_label)
    shard = _Shard(run_id, shard_label, lines, key_label, pool, stdb, cfg, stop or threading.Event())
    try:
        failures = shard.chain()
        if failures:        # the shard ran everything that could run: its lines without a verdict get NO_DATA
            msg = f"{len(failures)} failed: " + "; ".join(failures)
            log.error("run=%s shard=%s key=%s finished with failures: %s", run_id, shard_label, key_label, msg[:600])
            if stop is not None and stop.is_set():
                _finish_once(writer, run_id, shard_label, "failed", STOPPED)
                return False
            shard.fill_verdicts(msg)
            _finish_once(writer, run_id, shard_label, "done", msg[:1000])
            return True
    except StageFailed as e:
        log.error("run=%s shard=%s key=%s failed: %s", run_id, shard_label, key_label, e)
        shard.fill_verdicts(str(e))
        _finish_once(writer, run_id, shard_label, "failed", str(e))
        return False
    except Exception as e:                     # noqa: BLE001 - a shard must not take the others down
        log.exception("run=%s shard=%s key=%s crashed", run_id, shard_label, key_label)
        shard.fill_verdicts(f"{type(e).__name__}: {e}")
        _finish_once(writer, run_id, shard_label, "failed", f"{type(e).__name__}: {e}")
        return False
    shard.fill_verdicts("no offers could be read for the line")
    _finish_once(writer, run_id, shard_label, "done")
    return True


# ---------------------------------------------------------------- the chain

class _Shard:
    def __init__(self, run_id, label, lines, key_label, pool, stdb, cfg, stop):
        self.run_id, self.label, self.lines = run_id, label, lines
        self.key_label, self.pool, self.stdb, self.cfg, self.stop = key_label, pool, stdb, cfg, stop
        self.line_ids = [x["line_id"] for x in lines]
        self._base_ids: dict[str, str] = {"anchor": cfg.anchor_result_set}    # logical name -> result set id
        self._local = threading.local()       # per-batch ids of the batch threads (see ids)
        self._writers: dict[str, RunWriter] = {}
        self._prior: list[dict] = []          # query rows of an earlier attempt at this shard (resume)
        self.failures: list[str] = []         # stages that failed for good, as text
        self.alt_scope = "flagged"            # S5S: 'flagged' lines only, or 'all' (alternatives on request)

    @property
    def ids(self) -> dict[str, str]:
        """Logical name -> result set id: the batch's own dict inside a batch thread, else the shard's."""
        return getattr(self._local, "ids", None) or self._base_ids

    def _in_batches(self, fn, items: list[tuple]) -> list:
        """Run fn(*item) for every item in its own thread (one batch each; the key slots bound the parallelism),
        each with its own copy of the ids. Returns the results in order."""
        out: list = [None] * len(items)
        no = [item[1] if callable(item[0]) else item[0] for item, _ in items]    # batch number of each item

        def target(i: int, item: tuple, ids: dict[str, str]) -> None:
            self._local.ids = ids
            try:
                out[i] = fn(*item)
            except Exception as e:             # noqa: BLE001 - a batch must not take the others down
                log.exception("run=%s shard=%s batch thread crashed", self.run_id, self.label)
                self.note_failure(no[i], "batch", f"{type(e).__name__}: {e}")
            finally:
                self._local.ids = None

        threads = [threading.Thread(target=target, args=(i, item, dict(ids)), daemon=True,
                                    name=f"shard-{self.label}-b{no[i]}")
                   for i, (item, ids) in enumerate(items)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        return out

    # -- the chain
    def chain(self) -> list[str]:
        """Run the stages of every batch. A stage that still fails after its retries fails only the lines of its
        batch for that stage; the stages that can run on what exists go on. Returns the failures as text lines
        (empty: everything ran). Raises StageFailed only when the seed cannot be made (nothing can run)."""
        ids = self.ids
        self.load_prior()
        self.stage("S0", "seed", batch=0)
        self.soft("T0", "transit", batch=0)
        seed_all = ids["seed"]
        step = self.cfg.batch_lines
        istep = max(1, min(self.cfg.ident_batch_lines, step))
        batches = [self.lines[i:i + step] for i in range(0, len(self.lines), step)]
        self.offer_sets: list[str] = []         # final offers of each batch (and of its alternatives)
        self.verdict_sets: list[str] = []
        self.final_verdicts: list[dict] = []    # rows of the verdicts that stand at the end (for the refresh picks)
        # Every batch runs its own chain in its own thread, start to end: 1. identification and candidates (S1A, S1,
        # S2 / S1G, S2G), 2. offers and verdicts (S3R, S3, S4, broker branch), 3. alternatives. No batch waits for
        # another one, so a slow batch does not hold back the offers of the others. Identification of a batch runs in
        # small identification batches (ident_batch_lines, one kind of line each, numbered 1.. over the shard), all of
        # them at once; the batch's seed, prelim and candidates are then unions (inline subqueries, no extra query)
        # of theirs.
        subs: list[list[tuple[int, list[dict]]]] = [[] for _ in batches]   # per batch: (identification no, lines)
        n = 0
        for k, chunk in enumerate(batches):
            for kind_lines in ([x for x in chunk if route(x) == "mpn"],
                               [x for x in chunk if route(x) == "generic"],
                               [x for x in chunk if route(x) == "spec"]):
                for j in range(0, len(kind_lines), istep):
                    n += 1
                    subs[k].append((n, kind_lines[j:j + istep]))
        base = dict(ids)
        self._in_batches(self._batch, [((b, chunk, subs[b - 1], seed_all), base)
                                       for b, chunk in enumerate(batches, start=1)])
        if self.stop.is_set():
            raise StageFailed(STOPPED)

        # refresh the offers behind the best answers of every line. The picks are not a query of their own: S8R and
        # S8 take them as a subquery over the merged offer and verdict sets (unions written into the SQL).
        if any(r.get(c) for r in self.final_verdicts for c in PICK_URLS):
            ids["picks"] = "(" + PICKS_SQL.format(offers=union_ids(self.offer_sets),
                                                  verdict=union_ids(self.verdict_sets)) + ")"
            if self.stage_or_empty("S8R", "refresh_raw", "nothing to refresh", batch=0, line_ids=self.line_ids):
                self.soft("S8", "checks", batch=0)
        return self.failures

    def _batch(self, b: int, chunk: list[dict], subs: list[tuple[int, list[dict]]], seed_all: str) -> None:
        """The whole chain of one batch, phase after phase; a phase that has nothing more to run ends the batch.
        Identification runs in the batch's identification batches (subs), in parallel, and is merged after."""
        ident = self._in_batches(self._phase, [((self.batch_prelim, n, sub, seed_all), dict(self.ids))
                                               for n, sub in subs])
        st = self.merge_ident(chunk, [x for x in ident if x], seed_all)
        if st:
            self._local.ids = st["ids"]
        for phase in (self.batch_offers, self.batch_alternatives):
            if not st:
                return
            st = self._phase(phase, b, st)

    def _phase(self, fn, b: int, *args) -> dict | None:
        """Run one phase of one batch; returns its state (with a snapshot of the ids) or None when the batch has
        nothing more to run. A failed stage fails only this batch's later phases."""
        if fn is None or self.stop.is_set():
            return None
        try:
            st = fn(b, *args)
        except StageFailed as e:
            if self.stop.is_set():
                raise
            self.note_failure(b, "batch", str(e))
            return None
        if st is not None:
            st["ids"] = dict(self.ids)
        return st

    def note_failure(self, batch: int, stage: str, message: str) -> None:
        text = f"{stage} b{batch}: {message}"[:300]
        self.failures.append(text)
        log.error("run=%s shard=%s %s (the shard goes on with what exists)", self.run_id, self.label, text)

    def batch_prelim(self, b: int, chunk: list[dict], seed_all: str) -> dict | None:
        """Phase 1 of an identification batch: identification (prelim) and candidate part numbers. Returns the
        result sets of its candidates (mpn and generic lines apart) and of its prelim, or None when it has no
        candidates. The seed and {{generic}} are inline subqueries over the shard's seed (no helper query)."""
        ids = self.ids
        gen_ids = [x["line_id"] for x in chunk if route(x) == "generic"]
        mpn_ids = [x["line_id"] for x in chunk if route(x) == "mpn"]
        spec_lines = [x for x in chunk if route(x) == "spec"]
        st: dict = {"cand_mpn": [], "cand_gen": [], "prelim": None}
        if mpn_ids:
            mpn_seed = f"(SELECT * FROM {seed_all} WHERE line_id IN ({', '.join(map(str, mpn_ids))}))"
            ids["seed"] = mpn_seed
            ids["terms"] = terms_sql([x for x in chunk if x["line_id"] in mpn_ids])
            ids["commodity"] = commodity_sql([x for x in chunk if x["line_id"] in mpn_ids])
            mkw = {"batch": b, "line_ids": mpn_ids}
            s1 = self.soft("S1A", "s1a", **mkw) and self.soft("S1", "prelim", **mkw)
            if s1 and s1.total_rows != 0:
                st["prelim"] = ids["prelim"]
            else:                               # S2 still runs, on the BOM part numbers only
                ids["prelim"] = empty_prelim(mpn_seed)
            out = self.soft("S2", "cand_mpn", **mkw)
            if out and out.total_rows:
                st["cand_mpn"].append(ids["cand_mpn"])
        if gen_ids:
            gkw = {"batch": b, "line_ids": gen_ids}
            ids["generic"] = inline(GENERIC_SQL.format(seed=seed_all, ids=", ".join(map(str, gen_ids)),
                                                       specs=specs_sql([x for x in chunk if x["line_id"] in gen_ids])))
            if self.soft("S1G", "generic_raw", **gkw):
                out = self.soft("S2G", "cand_gen", **gkw)
                if out and out.total_rows:
                    st["cand_gen"].append(ids["cand_gen"])
                    self.generic_prelim(b, gen_ids)
                elif out:
                    log.warning("run=%s shard=%s batch=%d: no part number chosen for the generic lines",
                                self.run_id, self.label, b)
        if spec_lines:
            # Part chat lines: DigiKey search (S1Q), pick (S2Q). Their candidates join the mpn ones, so that S3R prices
            # them with its DigiKey branch too; their prelim rows come from the best candidate, as for generic lines.
            spec_ids = [x["line_id"] for x in spec_lines]
            qkw = {"batch": b, "line_ids": spec_ids}
            ids["spec"] = inline(spec_sql(spec_lines, seed_all))
            if self.soft("S1Q", "spec_raw", **qkw):
                out = self.soft("S2Q", "cand_spec", **qkw)
                if out and out.total_rows:
                    st["cand_mpn"].append(ids["cand_spec"])
                    # the prelim's own pick (GEN_PRELIM_SQL) must not prefer an evaluation board or module (aux)
                    self.generic_prelim(b, spec_ids, "(SELECT * REPLACE (CASE WHEN aux THEN -1 ELSE match_level END "
                                                     f"AS match_level) FROM {ids['cand_spec']})")
                elif out:
                    log.warning("run=%s shard=%s batch=%d: no part number chosen for the spec lines",
                                self.run_id, self.label, b)
        if not st["cand_mpn"] and not st["cand_gen"]:
            return None
        return st

    def generic_prelim(self, b: int, gen_ids: list[int], cand: str | None = None) -> None:
        """Prelim rows (stage S1) of the generic lines of an identification batch, from the best S2G candidate of
        each line: one pure-SQL query that is ingested. A failure is noted; nothing else depends on it."""
        try:
            self.execute("S1", GEN_PRELIM_SQL.format(cand_gen=cand or self.ids["cand_gen"]), batch=GEN_PRELIM_BATCH + b,
                         line_ids=gen_ids, tag="gen_prelim", mode="ingest", order_by="line_id")
        except StageFailed as e:
            if self.stop.is_set():
                raise
            self.note_failure(b, "S1 (generic)", str(e))

    def merge_ident(self, chunk: list[dict], sts: list[dict], seed_all: str) -> dict | None:
        """State of a phase-2 batch from the states of its identification batches: seed, candidates and prelim
        as unions of theirs (inline subqueries). None when no identification batch has candidates."""
        if not sts:
            return None
        chunk_ids = [x["line_id"] for x in chunk]
        ids = dict(self._base_ids)
        ids["seed"] = f"(SELECT * FROM {seed_all} WHERE line_id IN ({', '.join(map(str, chunk_ids))}))"
        mpn = [c for st in sts for c in st["cand_mpn"]]
        gen = [c for st in sts for c in st["cand_gen"]]
        if mpn and gen:
            ids["candidates"] = inline(CANDIDATES_SQL.format(a=union_ids(mpn), b=union_ids(gen)))
        else:
            ids["candidates"] = union_ids(mpn or gen)
        prelims = [st["prelim"] for st in sts if st["prelim"]]
        if prelims:
            ids["prelim"] = union_ids(prelims)
        # only generic matches to price: they are looked up on LCSC alone, so S3R's DigiKey branch has no input
        return {"chunk_ids": chunk_ids, "prelim_ok": bool(prelims), "gen_only": bool(gen) and not mpn, "ids": ids}

    def batch_offers(self, b: int, st: dict) -> dict | None:
        """Phase 2 of a batch: offers and verdicts, broker branch."""
        ids = self.ids
        chunk_ids = st["chunk_ids"]
        kw = {"batch": b, "line_ids": chunk_ids}
        if "transit" not in ids:
            self.note_failure(b, "S3", "no transit table (T0 failed), offers cannot be normalised")
            return
        no_offers = "no page names any candidate, the lines get NO_DATA"
        if st.get("gen_only"):                  # the search branch alone (S3R would stop on its empty fetch branch)
            if not self.stage_or_empty("S3RA", "offers_raw", no_offers, **kw):
                return
        elif not self.raw_stage("S3R", "offers_raw", no_offers, **kw):
            return
        if not self.soft("S3", "offers", **kw):
            return
        out = self.soft("S4", "verdict", **kw)
        batch_offers = ids["offers"]
        if not out:
            self.offer_sets.append(batch_offers)        # offers stand, there is no verdict to refresh from
            return
        batch_verdict = ids["verdict"]
        verdict_rows = self.rows_of(out, "verdict", **kw)

        # broker branch: lines with no usable standard answer (decided from the S4 rows already in hand). Not for
        # generic lines (bought on LCSC only) nor spec lines: S3BR reads role 'original' alone.
        if any(r.get("verdict") in BROKER_VERDICTS and r.get("role") not in ("generic_match", "spec_match")
               for r in verdict_rows) and self.raw_stage(
                "S3BR", "broker_raw", "no broker pages for the lines without a standard answer, S3B skipped", **kw):
            if self.soft("S3B", "offers_b", over={"offers_raw": ids["broker_raw"]}, **kw):
                union = union_ids([batch_offers, ids["offers_b"]])
                out2 = self.soft("S4", "verdict2", over={"offers": union}, batch=b + SECOND_PASS_BATCH,
                                 line_ids=chunk_ids)
                if out2:
                    batch_offers, batch_verdict = union, ids["verdict2"]
                    verdict_rows = self.rows_of(out2, "verdict2", batch=b + SECOND_PASS_BATCH, line_ids=chunk_ids)
                else:                           # the standard verdict stands; the broker offers are still stored
                    batch_offers = union
        self.offer_sets.append(batch_offers)
        self.verdict_sets.append(batch_verdict)
        self.final_verdicts.extend(verdict_rows)
        ids["offers"], ids["verdict"] = batch_offers, batch_verdict

        return st

    def batch_alternatives(self, b: int, st: dict) -> None:
        """Phase 3 of a batch: alternatives (not for generic lines: S5S selects roles 'original' and joins the
        prelim). S5S decides in SQL (verdict and lifecycle) which lines get one."""
        ids = self.ids
        kw = {"batch": b, "line_ids": st["chunk_ids"]}
        if not st["prelim_ok"]:
            return None
        seed_out = self.soft("S5S", "alt_seed", **kw)
        if not seed_out or not seed_out.total_rows:    # no line needs an alternative (a 0-row set cannot be queried)
            return
        pages = self.soft("S5P", "alt_pages_found", **kw)
        if not pages:
            return
        if not pages.side_sets:
            self.note_failure(b, "S5P", "the server named no result set with the stored search pages in its notes")
            return
        ids["alt_pages"] = pages.side_sets[0]           # S5X reads the stored pages, not S5P's own rows
        if not self.soft("S5X", "alt_extract", **kw):
            return
        alts = self.soft("S5", "alternatives", **kw)
        if not alts or alts.total_rows == 0:
            return
        if not self.soft("S6C", "alt_candidates", **kw):
            return
        if not self.raw_stage("S6R", "alt_offers_raw", "no offers for the alternatives, S6 and S6V skipped",
                                   over={"candidates": ids["alt_candidates"]}, **kw):
            return
        if not self.soft("S6", "alt_offers", over={"offers_raw": ids["alt_offers_raw"],
                                                   "candidates": ids["alt_candidates"]}, **kw):
            return
        self.offer_sets.append(ids["alt_offers"])
        out = self.soft("S6V", "alt_verdict", over={"offers": ids["alt_offers"]}, **kw)
        if out:
            self.verdict_sets.append(ids["alt_verdict"])
            self.final_verdicts.extend(self.rows_of(out, "alt_verdict", **kw))

    def fill_verdicts(self, reason: str) -> None:
        """Every line of the shard ends with a verdict: those that have no S4 verdict row in the database (their
        batch or stages failed, no candidate, no offer) get a NO_DATA one, written without a Keenable query
        (query stage S4, batch SYNTH_BATCH, cost 0) with the reason in the query notes. Never raises."""
        if self.stop.is_set():                    # the worker is stopping: leave the lines as they are
            return
        try:
            have = {r["line_id"] for r in self.stdb.sql(
                "SELECT line_id FROM verdict WHERE run_id = '%s' AND stage = 'S4'" % self.run_id.replace("'", "''"))}
            missing = [x for x in self.lines if x["line_id"] not in have]
            if not missing:
                return
            ids = [x["line_id"] for x in missing]
            writer = self._writer(self.key_label)
            qk = writer.begin("S4", SYNTH_BATCH, self._first_attempt("S4", SYNTH_BATCH), ids, "no_data",
                              "NO_DATA " + reason)
            rows = map_rows("S4", [{"line_id": x["line_id"], "role": "original", "mpn": x["mpn"], "verdict": "NO_DATA",
                                    "need_qty": (x.get("qty_per_board") or 1) * self.cfg.build_qty, "n_offers": 0}
                                   for x in missing])
            writer.page(qk, "S4", rows, page_no=0, offset=0, is_last=True, total_rows=len(rows), result_set_id="",
                        page_result_set_id="", preview_only=False,
                        notes=[f"sourcer: no verdict could be computed for {len(rows)} lines, NO_DATA written: "
                               f"{reason}"[:400]], duration_ms=0, cost_usd=0.0, n_queries=0)
            log.warning("run=%s shard=%s: NO_DATA verdict written for lines %s", self.run_id, self.label, ids)
        except Exception as e:                    # noqa: BLE001
            log.error("run=%s shard=%s could not write the NO_DATA verdicts: %s", self.run_id, self.label, e)

    # -- stage helpers
    def soft(self, name: str, out: str, *, batch: int, line_ids: list[int] | None = None,
             over: dict[str, str] | None = None) -> Outcome | None:
        """stage() that does not stop the shard: a stage that fails for good (after its retries) is noted and None is
        returned, so that the caller runs what can still run. Also None when the template does not exist."""
        try:
            return self.stage(name, out, batch=batch, line_ids=line_ids, over=over)
        except StageFailed as e:
            if self.stop.is_set():
                raise
            self.note_failure(batch, name, str(e))
            return None

    def soft_query(self, name: str, out: str, sql: str, *, batch: int, line_ids: list[int]) -> str | None:
        """query() that does not stop the shard: the result set id, or None after a noted failure."""
        try:
            return self.query(name, out, sql, batch=batch, line_ids=line_ids)
        except StageFailed as e:
            if self.stop.is_set():
                raise
            self.note_failure(batch, name, str(e))
            return None

    def stage_or_empty(self, name: str, out: str, message: str, *, batch: int, **kw) -> bool:
        """Run an intermediate stage that fills `out`. False, with a warning, when the server says its input was
        empty ("produced 0 rows") or when its result set has no rows: the stages reading it cannot run.
        False too (and the failure noted) when the stage failed for good."""
        try:
            res = self.stage(name, out, batch=batch, **kw)
        except StageFailed as e:
            if self.stop.is_set():
                raise
            if EMPTY_FROM not in str(e):
                self.note_failure(batch, name, str(e))
                return False
            res = None
        if res is None or res.total_rows == 0:
            log.warning("run=%s shard=%s batch=%d: %s", self.run_id, self.label, batch, message)
            return False
        return True

    def raw_stage(self, name: str, out: str, message: str, *, batch: int, **kw) -> bool:
        """A raw-offers stage (S3R, S3BR, S6R: a search branch and a fetch branch). When the server stops with
        "produced 0 rows" because one branch had nothing to read, the stage is run again one branch at a time
        (name + 'A', name + 'B'), each of which may be empty, and the non-empty results stand in as their union.
        False, with a warning, when nothing is left; False and a noted failure when the stage failed for good."""
        try:
            res = self.stage(name, out, batch=batch, **kw)
        except StageFailed as e:
            if self.stop.is_set():
                raise
            if EMPTY_FROM not in str(e):
                self.note_failure(batch, name, str(e))
                return False
            return self.by_branch(name, out, message, batch=batch, **kw)
        if res is None or res.total_rows == 0:
            log.warning("run=%s shard=%s batch=%d: %s", self.run_id, self.label, batch, message)
            return False
        return True

    def by_branch(self, name: str, out: str, message: str, *, batch: int, **kw) -> bool:
        parts: list[str] = []
        log.warning("run=%s shard=%s stage=%s batch=%d: a branch had nothing to read, running the branches one by one",
                    self.run_id, self.label, name, batch)
        for br in ("A", "B"):
            try:
                res = self.stage(name + br, f"{out}_{br.lower()}", batch=batch, **kw)
            except StageFailed as e:
                if self.stop.is_set():
                    raise
                if EMPTY_FROM not in str(e):
                    self.note_failure(batch, name + br, str(e))
                continue
            if res and res.total_rows != 0:
                parts.append(res.result_set_id)
        if not parts:
            log.warning("run=%s shard=%s batch=%d: %s", self.run_id, self.label, batch, message)
            return False
        self.ids[out] = union_ids(parts)
        return True

    def rows_of(self, out: Outcome | None, ref: str, *, batch: int, line_ids: list[int]) -> list[dict]:
        """Rows of an ingested verdict stage: those just ingested, or (when the stage was reused on a resume)
        read back with one collect query."""
        if out is None:
            return []
        if out.rows is not None:
            return out.rows
        try:
            return self.query("XV", f"{ref}_rows", "SELECT line_id, role, verdict, eta_standard_url, eta_overall_url, "
                              f"best_auth_url FROM {self.ids[ref]}", collect=True, batch=batch, line_ids=line_ids)
        except StageFailed as e:
            if self.stop.is_set():
                raise
            self.note_failure(batch, "XV", str(e))
            return []

    def stage(self, name: str, out: str, *, batch: int, line_ids: list[int] | None = None,
              over: dict[str, str] | None = None, code: int = 1) -> Outcome | None:
        """Render a stage from the ids so far (plus overrides), execute it, store its result set id as `out`.
        Returns None, with a warning, when the stage's template file does not exist (the stage is skipped).
        A stage in LOSSY whose notes report skipped searches or the 2,000-row limit is run again for
        the halves of its lines (down to single lines); see split_stage."""
        st = STAGES[name]
        if not template_exists(name):
            log.warning("run=%s shard=%s stage=%s skipped: template %s does not exist", self.run_id, self.label,
                        name, st.template)
            return None
        params = {"build_qty": self.cfg.build_qty, "max_generic": self.cfg.max_generic,
                  "destination": destination_code(self.cfg.destination), "alt_scope": self.alt_scope}
        if name == "S0":
            params["values"] = seed_values(self.lines)
        sql = render(name, {**self.ids, **(over or {})}, params)
        lines_here = line_ids or self.line_ids
        res = self.execute(name, sql, batch=batch, line_ids=lines_here, tag=out,
                           mode="ingest" if st.ingest else INTERMEDIATE, order_by=st.order_by)
        self.ids[out] = res.result_set_id
        if res.lost:
            if name in LOSSY and code == 1 and len(lines_here) > 1:
                return self.split_stage(name, out, res, batch=batch, line_ids=lines_here, over=over, code=code)
            log.warning("run=%s shard=%s stage=%s batch=%d lines=%s: some rows were lost, the result stands "
                        "(recorded in the query notes)", self.run_id, self.label, name, batch, lines_here)
        return res

    def split_stage(self, name: str, out: str, first: Outcome, *, batch: int, line_ids: list[int],
                    over: dict[str, str] | None, code: int) -> Outcome:
        """Run a lossy stage again for the two halves of its lines, every input restricted to the half, and let the
        halves' result sets stand in as one (a union). The halves are never split again (a stage costs at most twice
        its lines). If a half
        fails for good, the first (lossy) result stands. Batch numbers of the halves: batch + SPLIT_STEP * (c - 1),
        c the binary path (1; 2, 3; 4 ... 7), so that query keys stay unique and a resume finds them again."""
        mid = (len(line_ids) + 1) // 2
        parts: list[Outcome] = []
        log.warning("run=%s shard=%s stage=%s batch=%d: rows lost on %d lines, running it again for %d + %d lines",
                    self.run_id, self.label, name, batch, len(line_ids), mid, len(line_ids) - mid)
        try:
            for k, half in enumerate((line_ids[:mid], line_ids[mid:])):
                c = 2 * code + k
                cond = ", ".join(str(i) for i in half)
                restricted = {n: f"(SELECT * FROM {(over or {}).get(n) or self.ids[n]} WHERE line_id IN ({cond}))"
                              for n in STAGES[name].reads if n not in ("anchor", "transit")}
                try:
                    part = self.stage(name, out, batch=batch + SPLIT_STEP * (c - 1), line_ids=half,
                                      over={**(over or {}), **restricted}, code=c)
                except StageFailed as e:
                    if EMPTY_FROM not in str(e):
                        raise
                    part = Outcome("", 0, None, False)      # nothing left to read for this half: no rows, no loss
                if part is None:
                    raise StageFailed(f"{name}: no result for a half")
                parts.append(part)
        except StageFailed as e:
            if self.stop.is_set():
                raise
            self.note_failure(batch, name, f"re-run in halves failed, the first result stands: {e}")
            self.ids[out] = first.result_set_id
            return first
        rows = [p for p in parts if p.total_rows != 0]
        if not rows:                      # both halves came out empty: the first result (with its losses) stands
            self.ids[out] = first.result_set_id
            return first
        merged = union_ids([p.result_set_id for p in rows])
        sides = [p.side_sets[0] for p in rows if p.side_sets]
        side = (union_ids(sides),) if sides and len(sides) == len(rows) else ()
        self.ids[out] = merged
        return Outcome(merged, sum(p.total_rows or 0 for p in parts), None, any(p.degraded for p in parts), side,
                       any(p.lost for p in parts))

    def query(self, name: str, out: str, sql: str, *, batch: int, line_ids: list[int],
              collect: bool = False):
        """Helper query (stage name starts with X). Returns the rows (collect), else the result set id.
        Stores the id as `out`."""
        res = self.execute(name, sql, batch=batch, line_ids=line_ids, tag=out,
                           mode="collect" if collect else INTERMEDIATE, order_by="line_id")
        self.ids[out] = res.result_set_id
        if collect:
            return res.rows
        return res.result_set_id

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

    def execute(self, stage: str, sql: str, *, batch: int, line_ids: list[int], tag: str, mode: str,
                order_by: str | None = None) -> Outcome:
        """mode: 'ingest' (rows go to the database and are returned), 'done' (intermediate: sent with show_preview,
        its rows are never returned or read back), 'collect' (rows read back).
        A retryable failure (no matching message, connection reset, timeout, HTTP 5xx, rate limit) is tried again,
        up to cfg.max_attempts tries in all, after a pause; the next try goes to another key when one has a free
        slot (and then starts after a short pause), else to the same key after the backoff. A query that was
        abandoned by the client may be charged twice."""
        label = self.key_label
        if mode != "collect":
            old = self._reusable(stage, batch, sql)
            if old:
                log.info("run=%s shard=%s stage=%s reused result_set=%s of %s", self.run_id, self.label, stage,
                         old["result_set_id"], old["query_key"])
                return Outcome(old["result_set_id"], old.get("total_rows"), None, False,
                               tuple(side_sets_from_notes(old.get("notes") or [], old["result_set_id"])),
                               drops(old.get("notes") or []).lost)
        first = self._first_attempt(stage, batch)
        tries = max(1, self.cfg.max_attempts)
        for n, attempt in enumerate(range(first, first + tries)):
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
                if not e.retryable or n == tries - 1:
                    raise StageFailed(f"{stage} failed after {n + 1} "
                                      f"{'try' if n == 0 else 'tries'}: {message}"[:400]) from e
                other = self.pool.free_other(label)
                if other:
                    label, pause = other, SWITCH_PAUSE_S
                else:
                    pause = backoff_s(n, e.rate_limited)
                log.warning("run=%s shard=%s stage=%s try %d/%d failed (%s), next try on %s in %.0fs", self.run_id,
                            self.label, stage, n + 1, tries, message[:160], label, pause)
                self.stop.wait(pause)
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
        raise StageFailed(f"{stage} failed")      # not reachable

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

            res = client.select(sql, show_preview=mode == INTERMEDIATE)
            lost = drops(res.notes)
            if lost.text():
                res.notes = [*res.notes, "sourcer: " + lost.text()]
                log.warning("run=%s shard=%s stage=%s %s", self.run_id, self.label, stage, lost.text())
            rows = None
            if mode == "ingest":
                rows = self._ingest(writer, qk, client, stage, res, order_by, take)
            else:
                complete = res.rows is not None and not res.preview_only
                if mode == "collect":
                    rows = res.rows if complete else [r for _, page, _ in client.fetch_all(
                        res.result_set_id, order_by or "line_id", total_rows=res.total_rows, stage=stage,
                        sample_rows=res.sample_rows) for r in page]
                total = res.total_rows if res.total_rows is not None else (len(res.rows) if complete else None)
                n, cost = take()
                writer.done(qk, res.result_set_id, total, res.duration_ms, res.notes, cost, n)
        total = res.total_rows if res.total_rows is not None else (len(rows) if rows is not None else None)
        return Outcome(res.result_set_id, total, rows, res.degraded, tuple(res.side_result_sets), lost.lost)

    def _ingest(self, writer, qk, client, stage, res, order_by, take) -> list[dict]:
        """Send the rows of an ingested stage page by page; returns the rows when the stage is a verdict stage."""
        keep: list[dict] | None = [] if stage in ("S4", "S6V") else None

        def send(page_no, offset, rows, page_rs, is_last):
            n, cost = take()
            writer.page(qk, stage, map_rows(stage, rows), page_no=page_no, offset=offset, is_last=is_last,
                        total_rows=res.total_rows, result_set_id=res.result_set_id,
                        page_result_set_id=page_rs, preview_only=res.preview_only,
                        notes=res.notes if page_no == 0 else [], duration_ms=res.duration_ms if page_no == 0 else None,
                        cost_usd=cost, n_queries=n)
            if keep is not None:
                keep.extend(rows)

        if res.rows is not None and not res.preview_only:
            send(0, 0, res.rows, "", True)
            return keep
        if not order_by:
            raise StageFailed(f"{stage}: preview-only result and the stage has no order_by")
        prev = None                  # hold one page back so that the last one can be flagged
        n = 0
        for offset, rows, page_rs in client.fetch_all(res.result_set_id, order_by, total_rows=res.total_rows,
                                                      stage=stage, sample_rows=res.sample_rows):
            if prev is not None:
                send(*prev, False)
            prev = (n, offset, rows, page_rs)
            n += 1
        if prev is None:
            send(0, 0, [], "", True)
        else:
            send(*prev, True)
        return keep


def inline(sql: str) -> str:
    """A query as an inline subquery on one line: templates name their inputs in -- comments too, where a line
    break would end the comment."""
    return "(" + " ".join(sql.split()) + ")"


def union_ids(set_ids: list[str]) -> str:
    """What stands for the union of result sets in a template: the only id as it is, else a subquery."""
    unique = list(dict.fromkeys(set_ids))
    if len(unique) == 1:
        return unique[0]
    return "(" + " UNION ALL BY NAME ".join(f"SELECT * FROM {i}" for i in unique) + ")"


# {{generic}} of S1G / S2G: the spec is the canonical one of the resolve step when it has one (resolve.py), else the
# part number cell plus the description; ctype is the resolved component type ('' : S1G guesses it from the spec); raw
# is the part number cell plus the description when the spec replaced it ('' otherwise; S1G fetches szlcsc for it too).
GENERIC_SQL = """SELECT
  CAST(s.line_id AS BIGINT) AS line_id,
  CAST(coalesce(r.spec, trim(s.mpn || coalesce(' ' || nullif(trim(s.description), ''), ''))) AS VARCHAR) AS spec,
  CAST(s.qty_per_board AS BIGINT) AS qty_per_board,
  CAST(coalesce(r.ctype, '') AS VARCHAR) AS ctype,
  CAST(CASE WHEN r.spec IS NULL THEN '' ELSE trim(s.mpn || coalesce(' ' || nullif(trim(s.description), ''), '')) END
       AS VARCHAR) AS raw
FROM {seed} AS s
LEFT JOIN {specs} AS r ON r.line_id = s.line_id
WHERE s.line_id IN ({ids})
ORDER BY s.line_id"""

NO_SPECS = "(SELECT CAST(NULL AS BIGINT) AS line_id, CAST(NULL AS VARCHAR) AS spec, CAST(NULL AS VARCHAR) AS ctype WHERE false)"


def route(line: dict) -> str:
    """Kind the pipeline routes a line by: "spec" for a line of the part chat (see spec_of), else the resolved one
    (resolve.py), else the kind it was uploaded with."""
    if spec_of(line):
        return "spec"
    k = line.get("route") or line.get("kind")
    return "generic" if k == "generic" else "mpn"


# Lines from the part chat of the web app's KiCad window (issue #96) are uploaded as kind generic with a description
# that starts with SPEC_MARK and holds the search as JSON: {"queries": [...], "words": [...]}. Only the worker reads it,
# so the module, the uploads, the agent and the cache are unchanged. Such lines go through S1Q/S2Q (DigiKey) instead
# of S1G/S2G (LCSC) and their candidates (role spec_match) are priced like BOM part numbers.
SPEC_MARK = "spec:"
MAX_SPEC_QUERIES = 3
MAX_SPEC_WORDS = 12


def spec_of(line: dict) -> dict | None:
    """The search of a part chat line: {"queries": [...], "words": [...]}, cleaned; None for any other line."""
    desc = str(line.get("description") or "")
    if line.get("kind") != "generic" or not desc.startswith(SPEC_MARK):
        return None
    try:
        raw = json.loads(desc[len(SPEC_MARK):])
    except ValueError:
        return None
    if not isinstance(raw, dict):
        return None
    clean = lambda v, n, width: [str(x).strip()[:width] for x in (v if isinstance(v, list) else [])
                                 if isinstance(x, (str, int, float)) and str(x).strip()][:n]
    queries = clean(raw.get("queries"), MAX_SPEC_QUERIES, 100) or [str(line.get("mpn") or "").strip()[:100]]
    words = [re.sub(r"\s+", "", w.lower()) for w in clean(raw.get("words"), MAX_SPEC_WORDS, 30)]
    queries = [q for q in queries if q]
    if not queries:                         # nothing to search: the line goes the generic way
        return None
    return {"queries": queries, "words": [w for w in words if w]}


def spec_sql(lines: list[dict], seed: str) -> str:
    """{{spec}} of S1Q / S2Q as an inline table: line_id, spec (the line's part term), qty_per_board, queries, words.
    The phrases and words are a VALUES list joined to the seed result set, because Keenable refuses a query that
    reads FROM no result set, WEB_SEARCH or WEB_FETCH (a VALUES list alone is refused)."""
    def arr(items: list[str]) -> str:
        return "CAST([" + ", ".join(_q(x) for x in items) + "] AS VARCHAR[])"
    rows = []
    for x in lines:
        if sp := spec_of(x):
            rows.append(f"({int(x['line_id'])}, {arr(sp['queries'])}, {arr(sp['words'])})")
    return ("(SELECT CAST(s.line_id AS BIGINT) AS line_id, CAST(s.mpn AS VARCHAR) AS spec, "
            "CAST(s.qty_per_board AS BIGINT) AS qty_per_board, sq.queries, sq.words "
            f"FROM {seed} AS s JOIN (VALUES " + ", ".join(rows) + ") AS sq(line_id, queries, words) "
            "ON s.line_id = sq.line_id)")


def _q(v: str) -> str:
    return "'" + str(v).replace("'", "''") + "'"


def specs_sql(lines: list[dict]) -> str:
    """Resolved specs of generic lines as an inline table (line_id, spec, ctype); empty table when none."""
    rows = [f"({int(x['line_id'])}, {_q(r['spec'])}, {_q(r['type'])})" for x in lines
            if (r := x.get("resolve")) and r.get("kind") == "generic"]
    if not rows:
        return NO_SPECS
    return "(SELECT * FROM (VALUES " + ", ".join(rows) + ") AS rs(line_id, spec, ctype))"


def terms_sql(lines: list[dict]) -> str:
    """{{terms}} of S1A: per mpn line one row per search term (the BOM string first, then the resolved spellings)
    with the line's excluded variants (dotless keys joined by '|', '' for none)."""
    rows = []
    for x in lines:
        r = x.get("resolve") or {}
        excl = "|".join(r.get("exclude") or [])
        for term in [x["mpn"], *(r.get("terms") or [])]:
            rows.append(f"({int(x['line_id'])}, {_q(term)}, {_q(excl)})")
    return "(SELECT * FROM (VALUES " + ", ".join(rows) + ") AS rt(line_id, term, excl))"


NO_COMMODITY = "(SELECT CAST(NULL AS BIGINT) AS line_id WHERE false)"


def commodity_sql(lines: list[dict]) -> str:
    """{{commodity}} of S1: the ids of the mpn lines that are commodity passives (resolve.py), whose lifecycle S1
    leaves null; an empty table when none."""
    rows = [f"({int(x['line_id'])})" for x in lines if x.get("commodity")]
    if not rows:
        return NO_COMMODITY
    return "(SELECT CAST(line_id AS BIGINT) AS line_id FROM (VALUES " + ", ".join(rows) + ") AS rc(line_id))"

# Prelim rows (S1 shape) of the generic lines of a batch: the best S2G candidate of each line (S2G's own ranking).
# try_cast: a stored column that is NULL on every row comes back as VARCHAR ("Cannot mix values of type VARCHAR and
# INTEGER_LITERAL in COALESCE" on Keenable).
GEN_PRELIM_SQL = """SELECT
  CAST(line_id AS BIGINT) AS line_id,
  CAST(search_mpn AS VARCHAR) AS orderable_mpn,
  CAST(maker AS VARCHAR) AS manufacturer,
  CAST(package AS VARCHAR) AS package,
  CAST(coalesce(nullif(trim(CAST(descr AS VARCHAR)), ''), mpn) AS VARCHAR) AS "function",
  CAST(NULL AS VARCHAR) AS lifecycle,
  CAST(n_pages AS BIGINT) AS n_pages
FROM (
  SELECT
    *,
    row_number() OVER (
      PARTITION BY line_id
      ORDER BY try_cast(match_level AS INTEGER) DESC NULLS LAST, (coalesce(try_cast(in_stock_n AS BIGINT), 0) > 0) DESC,
               try_cast(unit_price_usd AS DOUBLE) ASC NULLS LAST, search_mpn
    ) AS pick
  FROM {cand_gen}
)
WHERE pick = 1
ORDER BY line_id"""

# The candidates of a batch with 'mpn' and generic lines: S2 rows and S2G rows in one set (S2's column set).
_CAND_COLS = """  CAST(line_id AS BIGINT) AS line_id,
  CAST(mpn AS VARCHAR) AS mpn,
  CAST(search_mpn AS VARCHAR) AS search_mpn,
  CAST(role AS VARCHAR) AS role,
  CAST(drop_in AS VARCHAR) AS drop_in,
  CAST(qty_per_board AS BIGINT) AS qty_per_board,
  CAST(maker AS VARCHAR) AS maker,
  CAST(package AS VARCHAR) AS package,
  CAST(pins AS INTEGER) AS pins,
  CAST(body_mm AS VARCHAR) AS body_mm,
  CAST("function" AS VARCHAR) AS "function",
  CAST(lifecycle AS VARCHAR) AS lifecycle,
  CAST(lifecycle_any AS VARCHAR) AS lifecycle_any"""
CANDIDATES_SQL = ("SELECT\n" + _CAND_COLS + "\nFROM {a}\nUNION ALL\nSELECT\n" + _CAND_COLS +
                  "\nFROM {b}\nORDER BY line_id, role, search_mpn")


def empty_prelim(seed: str) -> str:
    """A prelim with no rows and S2's typed columns, for S2 when S1A or S1 failed: the candidates are then the BOM
    part numbers as written."""
    return ("(SELECT CAST(NULL AS BIGINT) AS line_id, CAST(NULL AS VARCHAR) AS orderable_mpn, "
            "CAST(NULL AS VARCHAR) AS manufacturer, CAST(NULL AS VARCHAR) AS package, CAST(NULL AS INTEGER) AS pins, "
            "CAST(NULL AS VARCHAR) AS body_mm, CAST(NULL AS VARCHAR) AS \"function\", "
            f"CAST(NULL AS VARCHAR) AS lifecycle_auth, CAST(NULL AS VARCHAR) AS lifecycle_any FROM {seed} WHERE false)")


# Offers behind the best answers of each line: eta_standard_url, eta_overall_url and best_auth_url.
PICKS_SQL = """SELECT
  o.line_id AS line_id,
  o.search_mpn AS search_mpn,
  o.role AS role,
  o.url AS url,
  any_value(o.distributor) AS distributor,
  max(o.stock_n) AS prev_stock_n,
  min(o.unit_price_at_need) AS prev_unit_price
FROM {offers} AS o
JOIN {verdict} AS v ON o.line_id = v.line_id AND o.role = v.role AND o.search_mpn = v.mpn
WHERE o.url IS NOT NULL AND o.url IN (v.eta_standard_url, v.eta_overall_url, v.best_auth_url)
GROUP BY o.line_id, o.search_mpn, o.role, o.url"""
