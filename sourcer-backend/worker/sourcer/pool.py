"""Per-key clients and concurrency limits. Safe to use from several threads."""
from __future__ import annotations

import os
import threading
import time
from contextlib import contextmanager
from typing import Iterator

from .keenable import KeenableClient
from .keys import KeyRef


class KeyPool:
    def __init__(self, keys: list[KeyRef], max_parallel_per_key: int | None = None):
        if max_parallel_per_key is None:
            max_parallel_per_key = int(os.environ.get("KEENABLE_MAX_PARALLEL_PER_KEY", "8"))
        if max_parallel_per_key < 1:
            raise ValueError("max_parallel_per_key must be >= 1")
        timeout = int(os.environ.get("KEENABLE_TIMEOUT_S", "600"))
        self.labels: list[str] = [k.label for k in keys]
        self._clients = {k.label: KeenableClient(k, timeout_s=timeout) for k in keys}
        self._gap = float(os.environ.get("KEENABLE_MIN_START_GAP_S", "0.5"))
        self._gap_lock = threading.Lock()
        self._next_start = {k.label: 0.0 for k in keys}
        self._slots = {k.label: threading.BoundedSemaphore(max_parallel_per_key) for k in keys}
        self._max = max_parallel_per_key
        self._busy = {k.label: 0 for k in keys}         # queries running or waiting for a slot, per key
        self._busy_lock = threading.Lock()

    def client(self, label: str) -> KeenableClient:
        return self._clients[label]

    def free_other(self, label: str) -> str | None:
        """Label of another key that has a free slot right now (the least busy one), else None."""
        with self._busy_lock:
            free = [(self._busy[x], i, x) for i, x in enumerate(self.labels) if x != label and self._busy[x] < self._max]
        return min(free)[2] if free else None

    @contextmanager
    def slot(self, label: str) -> Iterator[None]:
        sem = self._slots[label]
        with self._busy_lock:
            self._busy[label] += 1
        try:
            sem.acquire()
        except BaseException:
            with self._busy_lock:
                self._busy[label] -= 1
            raise
        try:
            with self._gap_lock:
                now = time.monotonic()
                start = max(now, self._next_start[label])
                self._next_start[label] = start + self._gap
            if start > now:
                time.sleep(start - now)
            yield
        finally:
            sem.release()
            with self._busy_lock:
                self._busy[label] -= 1
