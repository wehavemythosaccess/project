"""Runtime settings of the worker, read from the environment (see CONTRACT.md, "Environment")."""
from __future__ import annotations

import os
import socket
from dataclasses import dataclass


class ConfigError(Exception):
    """A required environment variable is missing or a value is malformed."""


def _int(name: str, default: int, minimum: int = 1) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        raise ConfigError(f"{name} must be an integer, got {raw!r}") from None
    if value < minimum:
        raise ConfigError(f"{name} must be at least {minimum}, got {value}")
    return value


def _float(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = float(raw)
    except ValueError:
        raise ConfigError(f"{name} must be a number, got {raw!r}") from None
    if value <= 0:
        raise ConfigError(f"{name} must be positive, got {value}")
    return value


@dataclass(frozen=True)
class Config:
    anchor_result_set: str          # any existing result set id (one-row cross join in S0 and T0)
    build_qty: int = 10
    destination: str = "FI"
    batch_lines: int = 5            # lines per batch of phase 2 (offers, verdicts, alternatives)
    ident_batch_lines: int = 2      # lines per batch of phase 1 (identification), at most batch_lines
    max_attempts: int = 4           # tries per query (first try included), at least 3
    max_generic: int = 3            # part numbers chosen per generic line
    poll_interval: float = 3.0      # seconds between polls of the run queue
    worker_id: str = ""
    max_concurrent_runs: int = 2
    queue_ttl_s: int = 1800         # queued runs older than this are cancelled (expired in queue)
    max_shards: int = 0             # 0: one shard per key; otherwise at most this many shards
    cache_ttl_s: int = 86400        # lines sourced at most this long ago are replayed from the cache; 0: never
    cache_replay_gap_s: float = 0.25    # pause between two replayed lines
    resolve: bool = True            # resolve BOM lines with one model call before the searches (needs a Verda key)
    resolve_timeout_s: float = 20.0     # the resolve step waits at most this long, then lines are searched as uploaded

    @classmethod
    def from_env(cls) -> "Config":
        anchor = os.environ.get("SOURCER_ANCHOR_RESULT_SET", "").strip()
        if not anchor:
            raise ConfigError("SOURCER_ANCHOR_RESULT_SET is required (id of any existing result set)")
        return cls(
            anchor_result_set=anchor,
            build_qty=_int("SOURCER_BUILD_QTY", 10),
            destination=os.environ.get("SOURCER_DESTINATION", "").strip().upper() or "FI",
            batch_lines=_int("SOURCER_BATCH_LINES", 5),
            ident_batch_lines=_int("SOURCER_IDENT_BATCH_LINES", 2),
            max_attempts=_int("SOURCER_MAX_ATTEMPTS", 4, minimum=3),
            max_generic=_int("SOURCER_MAX_GENERIC", 3),
            poll_interval=_float("SOURCER_POLL_INTERVAL_S", 3.0),
            worker_id=os.environ.get("SOURCER_WORKER_ID", "").strip() or f"{socket.gethostname()}-{os.getpid()}",
            max_concurrent_runs=_int("SOURCER_MAX_CONCURRENT_RUNS", 2),
            queue_ttl_s=_int("SOURCER_QUEUE_TTL_S", 1800),
            max_shards=_int("SOURCER_MAX_SHARDS", 0, minimum=0),
            cache_ttl_s=_int("SOURCER_CACHE_TTL_S", 86400, minimum=0),
            cache_replay_gap_s=_float("SOURCER_CACHE_REPLAY_GAP_S", 0.25),
            resolve=os.environ.get("SOURCER_RESOLVE", "1").strip() not in ("0", "false", "off", "no"),
            resolve_timeout_s=_float("SOURCER_RESOLVE_TIMEOUT_S", 20.0),
        )
