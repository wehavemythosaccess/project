"""Run queue loop: claim queued runs and run them in background threads."""
from __future__ import annotations

import dataclasses
import logging
import threading
import time

from . import orders, pipeline
from .config import Config
from .pipeline import STOPPED
from .pool import KeyPool
from .stdb import Stdb, RunQueue

log = logging.getLogger("sourcer.service")
SHUTDOWN_GRACE_S = 20


class _Active:
    def __init__(self, run_id: str, shards: list[dict]):
        self.run_id, self.shards = run_id, shards
        self.stop = threading.Event()
        self.thread: threading.Thread | None = None


def serve(pool: KeyPool, stdb: Stdb, cfg: Config) -> None:
    queue = RunQueue(stdb)
    active: dict[str, _Active] = {}
    log.info("worker %s polling every %.1f s, keys: %s", cfg.worker_id, cfg.poll_interval, ", ".join(pool.labels))
    order_stop = threading.Event()
    orders.start(stdb, cfg.poll_interval, order_stop)   # prices, payments and Mouser orders
    try:
        while True:
            for run_id in [r for r, a in active.items() if not a.thread.is_alive()]:
                del active[run_id]
            if len(active) < cfg.max_concurrent_runs:
                try:
                    queued = queue.queued_runs()
                except Exception as e:                  # noqa: BLE001 - keep polling
                    log.error("could not read the run queue: %s", e)
                    queued = []
                for item in queued:
                    if len(active) >= cfg.max_concurrent_runs:
                        break
                    if item["run_id"] not in active:
                        _try_start(queue, item, pool, stdb, cfg, active)
            time.sleep(cfg.poll_interval)
    except KeyboardInterrupt:
        log.info("stopping")
        order_stop.set()
        for a in active.values():
            a.stop.set()
        deadline = time.monotonic() + SHUTDOWN_GRACE_S
        for a in active.values():
            a.thread.join(max(0.0, deadline - time.monotonic()))
            if a.thread.is_alive():
                pipeline.abort_shards(a.run_id, a.shards, stdb, STOPPED)


def _try_start(queue: RunQueue, item: dict, pool: KeyPool, stdb: Stdb, cfg: Config,
               active: dict[str, _Active]) -> None:
    run_id = item["run_id"]
    try:
        lines = queue.request_lines(run_id)
        if not lines:
            log.warning("run %s is queued but has no lines, skipped", run_id)
            return
        shards = pipeline.make_shards(lines, pool.labels, cfg.max_shards)
        if not queue.claim(run_id, cfg.worker_id, shards):
            return                                       # another worker was faster
    except Exception as e:                               # noqa: BLE001
        log.error("could not claim run %s: %s", run_id, e)
        return
    run_cfg = dataclasses.replace(cfg, build_qty=int(item.get("build_qty") or cfg.build_qty),
                                  destination=item.get("destination") or cfg.destination)
    entry = _Active(run_id, shards)

    def target() -> None:
        try:
            failed = pipeline.run(run_id, lines, pool, stdb, run_cfg, stop=entry.stop)
            log.info("run %s finished, failed shards: %s", run_id, ", ".join(failed) or "none")
        except Exception:                                # noqa: BLE001
            log.exception("run %s crashed", run_id)

    entry.thread = threading.Thread(target=target, name=f"run-{run_id}", daemon=True)
    active[run_id] = entry
    log.info("claimed run %s (%d lines, %d shards)", run_id, len(lines), len(shards))
    entry.thread.start()
