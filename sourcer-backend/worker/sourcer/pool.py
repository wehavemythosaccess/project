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
            max_parallel_per_key = int(os.environ.get("KEENABLE_MAX_PARALLEL_PER_KEY", "2"))
        if max_parallel_per_key < 1:
            raise ValueError("max_parallel_per_key must be >= 1")
        timeout = int(os.environ.get("KEENABLE_TIMEOUT_S", "600"))
        self.labels: list[str] = [k.label for k in keys]
        self._clients = {k.label: KeenableClient(k, timeout_s=timeout) for k in keys}
        self._gap = float(os.environ.get("KEENABLE_MIN_START_GAP_S", "3"))
        self._gap_lock = threading.Lock()
        self._next_start = {k.label: 0.0 for k in keys}
        self._slots = {k.label: threading.BoundedSemaphore(max_parallel_per_key) for k in keys}

    def client(self, label: str) -> KeenableClient:
        return self._clients[label]

    @contextmanager
    def slot(self, label: str) -> Iterator[None]:
        sem = self._slots[label]
        sem.acquire()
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
