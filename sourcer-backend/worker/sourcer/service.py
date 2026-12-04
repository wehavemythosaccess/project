"""Run queue loop: claim queued runs and run them in background threads."""
from __future__ import annotations

import dataclasses
import logging
import threading
import time

from . import alternatives, cache, demo, pipeline
from .config import Config
from .pipeline import STOPPED
from .pool import KeyPool
from .stdb import Stdb, RunQueue

log = logging.getLogger("sourcer.service")
SHUTDOWN_GRACE_S = 20
ALT_KEY = "alt:"                # key prefix in `active` of an alternatives request (the rest is the request id)
STALE_RUNNING_S = 30 * 60       # a run left running whose last update is older than this is closed, not resumed


def _age_s(row: dict, field: str) -> float:
    """Age in seconds of a timestamp column (microseconds since the epoch on the SQL endpoint)."""
    try:
        return time.time() - int(row.get(field) or 0) / 1e6
    except (TypeError, ValueError):
        return 0.0


class _Active:
    def __init__(self, run_id: str, shards: list[dict]):
        self.run_id, self.shards = run_id, shards
        self.stop = threading.Event()
        self.thread: threading.Thread | None = None


def serve(pool: KeyPool, stdb: Stdb, cfg: Config) -> None:
    queue = RunQueue(stdb)
    active: dict[str, _Active] = {}
    pending = _orphans(queue)           # runs a previous worker process left in status running
    stale = [r for r in pending if _age_s(r, "updated_at") > STALE_RUNNING_S]
    pending = [r for r in pending if r not in stale]
    for r in stale:
        log.info("run %s was left running and not updated for 30 min, closing it as cancelled", r["run_id"])
        _close(queue, r["run_id"], "left running by a stopped worker")
    alt_pending = _alt_orphans(queue)   # alternatives requests a previous worker process left running
    log.info("worker %s polling every %.1f s, keys: %s", cfg.worker_id, cfg.poll_interval, ", ".join(pool.labels))
    demo.start_autoload(stdb, cfg.cache_ttl_s)          # recorded demo runs, replayed through the line cache
    try:
        while True:
            for run_id in [r for r, a in active.items() if not a.thread.is_alive()]:
                del active[run_id]
            for run_id, a in active.items():            # cancelled from the web (cancel_run): stop its shards
                if a.stop.is_set() or run_id.startswith(ALT_KEY):
                    continue
                try:
                    if queue.status_of(run_id) == "cancelled":
                        log.info("run %s was cancelled, stopping it", run_id)
                        a.stop.set()
                except Exception as e:                  # noqa: BLE001 - keep polling
                    log.error("could not read the status of run %s: %s", run_id, e)
            while pending and len(active) < cfg.max_concurrent_runs:
                _try_resume(queue, pending.pop(0), pool, stdb, cfg, active)
            if not pending and len(active) < cfg.max_concurrent_runs:
                try:
                    queued = queue.queued_runs()
                except Exception as e:                  # noqa: BLE001 - keep polling
                    log.error("could not read the run queue: %s", e)
                    queued = []
                fresh = []
                for item in queued:
                    if _age_s(item, "created_at") > cfg.queue_ttl_s:
                        log.info("run %s waited in the queue for more than %d s, cancelling it", item["run_id"],
                                 cfg.queue_ttl_s)
                        _close(queue, item["run_id"], "expired in queue")
                    else:
                        fresh.append(item)
                for item in fresh:
                    if len(active) >= cfg.max_concurrent_runs:
                        break
                    if item["run_id"] not in active:
                        _try_start(queue, item, pool, stdb, cfg, active)
            if len(active) < cfg.max_concurrent_runs:     # runs first, then alternatives on request
                _poll_alternatives(queue, pool, stdb, cfg, active, alt_pending)
            time.sleep(cfg.poll_interval)
    except KeyboardInterrupt:
        log.info("stopping")
        for a in active.values():
            a.stop.set()
        deadline = time.monotonic() + SHUTDOWN_GRACE_S
        for a in active.values():
            a.thread.join(max(0.0, deadline - time.monotonic()))
            if a.thread.is_alive():
                pipeline.abort_shards(a.run_id, a.shards, stdb, STOPPED)


def _close(queue: RunQueue, run_id: str, note: str) -> None:
    try:
        queue.close(run_id, note)
    except Exception as e:                              # noqa: BLE001
        log.error("could not close run %s: %s", run_id, e)


def _orphans(queue: RunQueue) -> list[dict]:
    """Runs in status running when this process starts: no worker of this process owns them, so the process that
    did is gone (a deploy restarts the worker). They are run again (see _try_resume)."""
    try:
        rows = queue.running_runs()
    except Exception as e:                              # noqa: BLE001 - serving new runs matters more
        log.error("could not read the runs left running: %s", e)
        return []
    if rows:
        log.info("runs left running by an earlier worker, to be resumed: %s", ", ".join(r["run_id"] for r in rows))
    return rows


def _try_resume(queue: RunQueue, item: dict, pool: KeyPool, stdb: Stdb, cfg: Config,
                active: dict[str, _Active]) -> None:
    """Run a run left in status running again, with the shards stored for it. Stage queries that finished earlier
    with identical SQL are reused (nothing is charged for them), the rest is run. A shard that finished as done is
    not run again; one that finished as failed is, so that its failed stages are tried again. A run whose lines
    or shards cannot be read is finished as partial (its shards as failed)."""
    run_id = item["run_id"]
    try:
        lines = queue.request_lines(run_id) or queue.seeded_lines(run_id)    # CLI runs have no request lines
        stored = queue.shards_of(run_id)
        if not lines or not stored:
            raise ValueError("no lines or no shards stored")
    except Exception as e:                               # noqa: BLE001
        log.error("could not read run %s for resuming, finishing it as partial: %s", run_id, e)
        try:
            pipeline.abort_shards(run_id, [{"label": sp["label"], "key_label": sp["key_label"]}
                                           for sp in queue.shards_of(run_id)], stdb, "could not be resumed")
        except Exception as e2:                          # noqa: BLE001
            log.error("run %s could not be finished: %s", run_id, e2)
        return
    shards = []
    for i, sp in enumerate(stored):
        keep = sp["key_label"] in pool.labels or sp["label"] == cache.SHARD
        key = sp["key_label"] if keep else pool.labels[i % len(pool.labels)]
        shards.append({"label": sp["label"], "key_label": key, "line_ids": sp["line_ids"], "status": sp["status"]})
    todo = [{k: v for k, v in sp.items() if k != "status"} for sp in shards if sp["status"] != "done"]
    run_cfg = dataclasses.replace(cfg, build_qty=int(item.get("build_qty") or cfg.build_qty),
                                  destination=item.get("destination") or cfg.destination)
    if not todo:
        log.info("run %s: every shard is done, finishing the run", run_id)
        try:                                             # finish_shard closes the run when all its shards are done
            stdb.call("finish_shard", {"run_id": run_id, "shard_label": shards[0]["label"], "status": "done",
                                       "error": {"none": []}})
        except Exception as e:                           # noqa: BLE001
            log.error("run %s: could not finish it: %s", run_id, e)
        return
    board = demo.board(queue, run_id, lines, [x["line_id"] for x in lines])
    if board:                                            # a demo board is played again, not sourced
        _launch_demo(run_id, board, todo, stdb, run_cfg, active, "resumed")
        return
    _launch(run_id, lines, todo, pool, stdb, run_cfg, active, "resumed")


def _try_start(queue: RunQueue, item: dict, pool: KeyPool, stdb: Stdb, cfg: Config,
               active: dict[str, _Active]) -> None:
    run_id = item["run_id"]
    try:
        lines = queue.request_lines(run_id)
        if not lines:
            log.warning("run %s is queued but has no lines, skipped", run_id)
            return
        cached = cache.plan(queue, run_id, cfg)         # lines sourced before: replayed, not sent to Keenable
        board = demo.board(queue, run_id, lines, cached) if cached else None
        if board:                                        # the demo board: played like a real run, key by key
            shards = pipeline.make_shards(lines, pool.labels, cfg.max_shards)
            if not queue.claim(run_id, cfg.worker_id, shards):
                return
            _launch_demo(run_id, board, shards, stdb, cfg, active, "claimed")
            return
        shards = pipeline.make_shards([x for x in lines if x["line_id"] not in cached], pool.labels, cfg.max_shards)
        if cached:
            shards.append(cache.shard_of(cached))
        if not queue.claim(run_id, cfg.worker_id, shards):
            return                                       # another worker was faster
    except Exception as e:                               # noqa: BLE001
        log.error("could not claim run %s: %s", run_id, e)
        return
    run_cfg = dataclasses.replace(cfg, build_qty=int(item.get("build_qty") or cfg.build_qty),
                                  destination=item.get("destination") or cfg.destination)
    _launch(run_id, lines, shards, pool, stdb, run_cfg, active, "claimed")


def _launch_demo(run_id: str, board: dict, shards: list[dict], stdb: Stdb, cfg: Config, active: dict[str, _Active],
                 what: str) -> None:
    entry = _Active(run_id, shards)

    def target() -> None:
        try:
            try:                                         # the risk findings of the demo board come with it
                n = demo.copy_findings(stdb, run_id)
                if n:
                    log.info("run %s took %d risk findings from the demo run", run_id, n)
            except Exception as e:                       # noqa: BLE001
                log.warning("run %s: demo risk findings not copied: %s", run_id, e)
            failed = demo.perform(run_id, board, shards, stdb, cfg.batch_lines, entry.stop)
            log.info("run %s (demo board) finished, failed shards: %s", run_id, ", ".join(failed) or "none")
        except Exception:                                # noqa: BLE001
            log.exception("run %s crashed", run_id)
            pipeline.abort_shards(run_id, shards, stdb, "worker crashed")

    entry.thread = threading.Thread(target=target, name=f"run-{run_id}", daemon=True)
    active[run_id] = entry
    log.info("%s run %s (%d lines, demo board, %d shards)", what, run_id, len(board["lines"]), len(shards))
    entry.thread.start()


def _launch(run_id: str, lines: list[dict], shards: list[dict], pool: KeyPool, stdb: Stdb, run_cfg: Config,
            active: dict[str, _Active], what: str) -> None:
    entry = _Active(run_id, shards)
    cached = [i for sp in shards if sp["label"] == cache.SHARD for i in sp["line_ids"]]
    sourced = [sp for sp in shards if sp["label"] != cache.SHARD]

    def target() -> None:
        try:
            failed: list[str] = []
            replay = threading.Thread(
                target=lambda: cache.replay(run_id, cached, stdb, run_cfg, entry.stop) or failed.append(cache.SHARD),
                name=f"cache-{run_id}", daemon=True)
            if cached:
                replay.start()
            if sourced:                                  # an empty list would make pipeline.run split all lines
                failed += pipeline.run(run_id, lines, pool, stdb, run_cfg, stop=entry.stop, shards=sourced)
            if cached:
                replay.join()
            log.info("run %s finished, failed shards: %s", run_id, ", ".join(failed) or "none")
        except Exception:                                # noqa: BLE001
            log.exception("run %s crashed", run_id)
            pipeline.abort_shards(run_id, shards, stdb, "worker crashed")

    entry.thread = threading.Thread(target=target, name=f"run-{run_id}", daemon=True)
    active[run_id] = entry
    log.info("%s run %s (%d lines, %d of them from the cache, %d shards)", what, run_id, len(lines), len(cached),
             len(shards))
    entry.thread.start()


# ---------------------------------------------------------------- alternatives on request

def _finish_alt(queue: RunQueue, req_id: str, status: str, error: str = "") -> None:
    try:
        queue.finish_alternatives(req_id, status, error)
    except Exception as e:                              # noqa: BLE001
        log.error("could not finish alternatives request %s: %s", req_id, e)


def _alt_orphans(queue: RunQueue) -> list[dict]:
    """Alternatives requests in status running when this process starts: run again (finished queries with the same
    SQL are reused). One claimed more than 30 minutes ago is failed instead; its lines can be asked for again."""
    try:
        rows = queue.alt_requests("running")
    except Exception as e:                              # noqa: BLE001 - serving new runs matters more
        log.error("could not read the alternatives requests left running: %s", e)
        return []
    keep = []
    for r in rows:
        if _age_s(r, "updated_at") > STALE_RUNNING_S:
            log.info("alternatives request %s was left running for 30 min, failing it", r["id"])
            _finish_alt(queue, r["id"], "failed", "left running by a stopped worker")
        else:
            keep.append(r)
    if keep:
        log.info("alternatives requests left running, to be resumed: %s", ", ".join(r["id"] for r in keep))
    return keep


def _poll_alternatives(queue: RunQueue, pool: KeyPool, stdb: Stdb, cfg: Config, active: dict[str, _Active],
                       resume: list[dict]) -> None:
    """Start alternatives requests while there is room: those left running first, then queued ones, oldest first.
    A request waits while its run is queued or running; one whose run failed, was cancelled or is gone fails."""
    while resume and len(active) < cfg.max_concurrent_runs:
        req = resume.pop(0)
        try:
            run = queue.run_row(req["run_id"])
        except Exception as e:                          # noqa: BLE001
            log.error("could not read run %s of alternatives request %s: %s", req["run_id"], req["id"], e)
            continue
        if not run:
            _finish_alt(queue, req["id"], "failed", "the run is gone")
            continue
        _launch_alternatives(queue, req, run, pool, stdb, cfg, active, "resumed")
    if len(active) >= cfg.max_concurrent_runs:
        return
    try:
        queued = queue.alt_requests("queued")
    except Exception as e:                              # noqa: BLE001 - keep polling
        log.error("could not read the alternatives requests: %s", e)
        return
    for req in queued:
        if len(active) >= cfg.max_concurrent_runs:
            break
        if ALT_KEY + req["id"] in active:
            continue
        try:
            run = queue.run_row(req["run_id"])
            status = run.get("status") if run else None
            if status in ("queued", "running"):
                continue                                # asked before the run ended: it waits for the run
            if status not in ("complete", "partial"):
                _finish_alt(queue, req["id"], "failed", f"the run is {status or 'gone'}")
                continue
            claimed = queue.claim_alternatives(req["id"], cfg.worker_id)
        except Exception as e:                          # noqa: BLE001
            log.error("could not claim alternatives request %s: %s", req["id"], e)
            continue
        if claimed and claimed.get("status") == "running":
            _launch_alternatives(queue, claimed, run, pool, stdb, cfg, active, "claimed")


def _launch_alternatives(queue: RunQueue, req: dict, run: dict, pool: KeyPool, stdb: Stdb, cfg: Config,
                         active: dict[str, _Active], what: str) -> None:
    run_cfg = dataclasses.replace(cfg, build_qty=int(run.get("build_qty") or cfg.build_qty),
                                  destination=run.get("destination") or cfg.destination)
    entry = _Active(run["run_id"], [])

    def target() -> None:
        try:
            failures = alternatives.run_request(req, run, pool, stdb, run_cfg, entry.stop)
            status, error = ("failed", "; ".join(failures)) if failures else ("done", "")
        except Exception as e:                          # noqa: BLE001
            log.exception("alternatives request %s crashed", req["id"])
            status, error = "failed", f"{type(e).__name__}: {e}"
        if entry.stop.is_set():                         # the worker stops: the next one resumes the request
            return
        _finish_alt(queue, req["id"], status, error)
        log.info("alternatives request %s finished: %s", req["id"], status)

    entry.thread = threading.Thread(target=target, name=f"alts-{req['id']}", daemon=True)
    active[ALT_KEY + req["id"]] = entry
    log.info("%s alternatives request %s (run %s, %d lines)", what, req["id"], run["run_id"], len(req.get("line_ids") or []))
    entry.thread.start()
