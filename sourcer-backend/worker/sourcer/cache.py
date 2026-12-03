"""Line cache: lines an earlier run already sourced are replayed from its rows, not sent to Keenable.

The module decides what is a hit (`plan_cache`) and copies the rows (`replay_line`); the worker puts the
hits into one extra shard and replays them one line at a time, so that they still arrive as a stream."""
from __future__ import annotations

import logging
import threading

from . import demo, pipeline
from .config import Config
from .stdb import RunQueue, RunWriter, Stdb, _lit

log = logging.getLogger("sourcer.cache")

SHARD = "CACHE"                 # label of the shard that holds the cached lines (pipeline shards are A, B, ..)
KEY_LABEL = "cache"             # shown where the other shards show their Keenable key label
MAX_REPLAY_S = 20.0             # the pauses of one replay add up to at most this


def plan(queue: RunQueue, run_id: str, cfg: Config) -> list[int]:
    """Line ids of a queued run that the cache answers, ascending. Empty when the cache is off or cannot be read:
    the lines are then sourced as usual."""
    if cfg.cache_ttl_s <= 0:
        return []
    try:
        return whole_demo_only(queue, run_id, queue.plan_cache(run_id, cfg.cache_ttl_s))
    except Exception as e:                               # noqa: BLE001 - the cache is an optimisation
        log.warning("run %s: the line cache could not be read, sourcing every line: %s", run_id, e)
        return []


def whole_demo_only(queue: RunQueue, run_id: str, line_ids: list[int]) -> list[int]:
    """Rows of a demo run (demo.py) answer only a BOM that is the demo board: when every line of the run is cached
    from demo runs they all stay, otherwise the demo lines are dropped and sourced for real. Other lines stay."""
    rows = queue.s.sql(f"SELECT * FROM cached_line WHERE run_id = {_lit(run_id)}")
    from_demo = {int(r["line_id"]) for r in rows if str(r["source_run_id"]).startswith(demo.PREFIX)}
    if not from_demo or (len(from_demo) == len(line_ids) == len(queue.request_lines(run_id))):
        return line_ids
    log.info("run %s: %d lines match a demo run but the BOM is not the demo board, sourcing them", run_id, len(from_demo))
    return [i for i in line_ids if i not in from_demo]


def shard_of(line_ids: list[int]) -> dict:
    return {"label": SHARD, "key_label": KEY_LABEL, "line_ids": list(line_ids)}


def replay(run_id: str, line_ids: list[int], stdb: Stdb, cfg: Config, stop: threading.Event) -> bool:
    """Replay the cached lines with a pause between two of them and finish the cache shard. Never raises;
    returns True when every line was replayed. A line that was replayed before (resumed run) is skipped
    by the module."""
    writer = RunWriter(stdb, run_id, SHARD, KEY_LABEL)
    gap = min(cfg.cache_replay_gap_s, MAX_REPLAY_S / max(1, len(line_ids)))
    try:
        for line_id in line_ids:
            if stop.is_set():
                raise RuntimeError(pipeline.STOPPED)
            stdb.call("replay_line", {"run_id": run_id, "line_id": int(line_id)})
            stop.wait(gap)
    except Exception as e:                               # noqa: BLE001 - the other shards must go on
        log.error("run=%s shard=%s failed: %s", run_id, SHARD, e)
        pipeline._finish_once(writer, run_id, SHARD, "failed", str(e)[:300])
        return False
    log.info("run=%s shard=%s replayed %d cached lines", run_id, SHARD, len(line_ids))
    try:                                                 # lines from a demo run bring that run's risk findings along
        n = demo.copy_findings(stdb, run_id)
        if n:
            log.info("run=%s took %d risk findings from the demo run", run_id, n)
    except Exception as e:                               # noqa: BLE001 - the risk worker still analyses the run
        log.warning("run=%s demo risk findings not copied: %s", run_id, e)
    pipeline._finish_once(writer, run_id, SHARD, "done")
    return True
