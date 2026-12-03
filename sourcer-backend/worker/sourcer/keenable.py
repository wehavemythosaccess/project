"""Client for the Keenable SELECT MCP server (JSON-RPC over HTTP, one session per query)."""
from __future__ import annotations

import json
import logging
import re
import socket
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Any, Iterator

from .keys import KeyRef

URL = "https://select.keenable.ai/mcp"
PROTOCOL_VERSION = "2025-06-18"
MAX_RETRIES = 5
MAX_WAIT_S = 120
MIN_PAGE = 10
MAX_PAGE = 500
PAGE_BUDGET_CHARS = 40_000      # a response over about 50,000 characters comes back as a 3-row preview
DEFAULT_PAGE = 25               # only when no sample rows are known

log = logging.getLogger("sourcer.keenable")

_RS_ID = re.compile(r"\br[0-9a-f]{11}\b")
_DEGRADED = re.compile(r"(\d+) of \d+ .*?(?:failed and were skipped|semantic extraction failed)", re.I)
RATE_LIMIT_WAITS = (30, 60, 120)


@dataclass
class SelectResult:
    result_set_id: str
    total_rows: int | None
    columns: list[str]
    rows: list[dict] | None
    preview_only: bool
    notes: list[str]
    duration_ms: int
    side_result_sets: list[str] = field(default_factory=list)
    degraded: bool = False
    skipped: int = 0
    sample_rows: list[dict] = field(default_factory=list)   # the 3 rows of a preview-only response


class KeenableError(Exception):
    def __init__(self, message: str, status: int | None = None, retryable: bool = False):
        super().__init__(message)
        self.message = message
        self.status = status
        self.retryable = retryable

    def __str__(self) -> str:
        return self.message


def _is_timeout(e: BaseException) -> bool:
    if isinstance(e, (socket.timeout, TimeoutError)):
        return True
    return isinstance(e, urllib.error.URLError) and isinstance(e.reason, (socket.timeout, TimeoutError))


def _error_text(msg: dict) -> str:
    err = msg.get("error")
    if err is not None:
        text = err.get("message") if isinstance(err, dict) else str(err)
        return str(text or json.dumps(err))[:3000]
    parts = [c.get("text", "") for c in (msg.get("result") or {}).get("content", [])
             if isinstance(c, dict) and c.get("type") == "text"]
    return ("\n".join(p for p in parts if p) or "query failed")[:3000]


def is_rate_limited(msg: Any) -> bool:
    """True when the server refused with an isError result saying the rate limit was reached."""
    if not isinstance(msg, dict) or "error" in msg:
        return False
    result = msg.get("result") or {}
    return bool(result.get("isError")) and "reached the rate limit" in _error_text(msg).lower()


def side_sets_from_notes(notes: list[str], own: str = "") -> list[str]:
    """Result set ids named in server notes ("... saved as result set rXXXX"), other than `own`."""
    out: list[str] = []
    for t in notes:
        for m in _RS_ID.findall(t):
            if m != own and m not in out:
                out.append(m)
    return out


def parse_response(msg: dict, duration_ms: int = 0) -> SelectResult:
    """Turn a tools/call JSON-RPC response into a SelectResult; raise KeenableError on failure."""
    if not isinstance(msg, dict) or "raw" in msg and "result" not in msg and "error" not in msg:
        raise KeenableError("unexpected response from Keenable (no matching message)", retryable=False)
    result = msg.get("result") or {}
    if "error" in msg or result.get("isError"):
        raise KeenableError(_error_text(msg), retryable=False)
    meta = (result.get("_meta") or {}).get("webql_result")
    if not meta or not meta.get("result_set_id"):
        raise KeenableError("Keenable response has no result set", retryable=False)
    rsid = meta["result_set_id"]
    notes = [n.get("text", "") if isinstance(n, dict) else str(n) for n in meta.get("notes") or []]
    side = side_sets_from_notes(notes, rsid)
    skipped, degraded = 0, False
    for t in notes:
        for m in _DEGRADED.finditer(t):
            degraded = True
            skipped += int(m.group(1))
    full = "rows" in meta
    columns = meta.get("columns") or []
    columns = [c.get("name", c) if isinstance(c, dict) else c for c in columns]
    return SelectResult(
        result_set_id=rsid, total_rows=meta.get("total_rows"), columns=columns,
        rows=meta["rows"] if full else None, preview_only=not full, notes=notes,
        duration_ms=duration_ms, side_result_sets=side, degraded=degraded, skipped=skipped,
        sample_rows=[r for r in ((meta.get("preview") or {}).get("sample_rows") or []) if isinstance(r, dict)])


def page_size_for(sample_rows: list[dict]) -> int | None:
    """Rows per page so that a page stays under the response limit: 40,000 divided by the mean characters
    per sample row (JSON text), at least MIN_PAGE and at most MAX_PAGE. None when there are no sample rows."""
    sizes = [len(json.dumps(r, ensure_ascii=False, default=str)) for r in sample_rows or []]
    if not sizes:
        return None
    per_row = max(1.0, sum(sizes) / len(sizes))
    return int(min(MAX_PAGE, max(MIN_PAGE, PAGE_BUDGET_CHARS // per_row)))


class KeenableClient:
    # Page size that fitted last time, per stage name, shared by all clients. The first read of a stage takes
    # its page size from the sample rows of the preview (page_size_for); later reads of the same stage reuse
    # what fitted, because every page and every probe is a charged query.
    page_hints: dict[str, int] = {}

    def __init__(self, key: KeyRef, timeout_s: int = 600):
        self._key = key
        self.label = key.label
        self.timeout_s = timeout_s
        self._tls = threading.local()

    def __repr__(self) -> str:
        return f"KeenableClient(label={self.label!r})"

    @property
    def ok_count(self) -> int:
        """Successful queries made by the calling thread (each is charged)."""
        return getattr(self._tls, "n", 0)

    # -- wire ---------------------------------------------------------------
    def _rpc(self, method: str, params: dict | None, id_: int | None, sid: str | None) -> tuple[Any, str | None]:
        body: dict[str, Any] = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            body["params"] = params
        if id_ is not None:
            body["id"] = id_
        headers = {"Content-Type": "application/json",
                   "Accept": "application/json, text/event-stream",
                   "X-API-Key": self._key.secret}
        if sid:
            headers["Mcp-Session-Id"] = sid
        req = urllib.request.Request(URL, data=json.dumps(body).encode(), headers=headers, method="POST")
        with urllib.request.urlopen(req, timeout=self.timeout_s) as r:
            sid = r.headers.get("Mcp-Session-Id") or sid
            raw = r.read().decode("utf-8", "replace")
            ctype = r.headers.get("Content-Type", "")
        if id_ is None:
            return None, sid
        if ctype.startswith("text/event-stream"):
            msgs = []
            # Split on \n only: str.splitlines() also breaks on U+2028, U+0085 and similar characters,
            # which occur unescaped inside page text and would cut the JSON line in two.
            for ln in raw.split("\n"):
                ln = ln.rstrip("\r")
                if ln.startswith("data:") and ln[5:].strip():
                    try:
                        msgs.append(json.loads(ln[5:]))
                    except ValueError:
                        continue
            msgs = [m for m in msgs if isinstance(m, dict) and m.get("id") == id_]
            return (msgs[-1] if msgs else {"raw": raw[:2000]}), sid
        try:
            return json.loads(raw), sid
        except ValueError:
            raise KeenableError("Keenable returned a non-JSON response", retryable=True) from None

    def _attempt(self, sql: str, show_preview: bool = False) -> dict:
        _, sid = self._rpc("initialize", {"protocolVersion": PROTOCOL_VERSION, "capabilities": {},
                                          "clientInfo": {"name": "sourcer", "version": "1.0"}}, 1, None)
        self._rpc("notifications/initialized", None, None, sid)
        msg, _ = self._rpc("tools/call", {"name": "select",
                                          "arguments": {"query": sql, "show_preview": show_preview}}, 3, sid)
        return msg

    # -- public -------------------------------------------------------------
    def select(self, sql: str, show_preview: bool = False) -> SelectResult:
        """Run one query. With show_preview the server returns no rows (only the result set id, the row count
        and the notes) and the result is marked preview-only without rows: use it for stages whose rows are
        never read."""
        t0 = time.monotonic()
        retries = 0
        rl_retries = 0
        while True:
            try:
                msg = self._attempt(sql, show_preview)
                if is_rate_limited(msg):
                    if rl_retries >= len(RATE_LIMIT_WAITS):
                        raise KeenableError("Keenable rate limit still reached after "
                                            f"{len(RATE_LIMIT_WAITS)} retries", retryable=True)
                    wait = RATE_LIMIT_WAITS[rl_retries]
                    rl_retries += 1
                    log.warning("key=%s rate limit, retry %d in %ds", self.label, rl_retries, wait)
                    time.sleep(wait)
                    continue
                break
            except urllib.error.HTTPError as e:
                code = e.code
                try:
                    e.read()
                except Exception:
                    pass
                if code in (429, 503):
                    if retries >= MAX_RETRIES:
                        raise KeenableError(f"Keenable HTTP {code} after {MAX_RETRIES} retries",
                                            status=code, retryable=True) from None
                    retries += 1
                    ra = e.headers.get("Retry-After") if e.headers else None
                    try:
                        wait = int(ra) if ra else 20 * retries
                    except ValueError:
                        wait = 20 * retries
                    wait = max(0, min(wait, MAX_WAIT_S))
                    log.warning("key=%s HTTP %s, retry %d in %ds", self.label, code, retries, wait)
                    time.sleep(wait)
                    continue
                if code in (401, 403):
                    raise KeenableError(f"Keenable rejected the key ({code}): unauthorized",
                                        status=code, retryable=False) from None
                if code == 402:
                    raise KeenableError("Keenable key is out of credits (402)",
                                        status=code, retryable=False) from None
                raise KeenableError(f"Keenable HTTP error {code}", status=code,
                                    retryable=code >= 500) from None
            except KeenableError:
                raise
            except (OSError, urllib.error.URLError) as e:
                if _is_timeout(e):
                    log.warning("key=%s timeout after %ss", self.label, self.timeout_s)
                    raise KeenableError(
                        f"Keenable query timed out client-side after {self.timeout_s}s "
                        "and may still have been charged", retryable=True) from None
                raise KeenableError(f"Keenable connection error: {type(e).__name__}",
                                    retryable=True) from None
        ms = int((time.monotonic() - t0) * 1000)
        try:
            res = parse_response(msg, ms)
            if show_preview:
                res.rows, res.preview_only = None, True
        except KeenableError as e:
            log.warning("key=%s query failed after %dms: %s", self.label, ms, e.message[:200])
            raise
        self._tls.n = self.ok_count + 1
        log.info("key=%s duration_ms=%d result_set=%s rows=%s degraded=%s skipped=%d", self.label, ms,
                 res.result_set_id, res.total_rows, res.degraded, res.skipped)
        return res

    def fetch_all(self, result_set_id: str, order_by: str, page: int | None = None, total_rows: int | None = None,
                  stage: str = "", sample_rows: list[dict] | None = None
                  ) -> Iterator[tuple[int, list[dict], str]]:
        """Pages of a stored result set. Every page is a query and is charged. The page size is the one that fitted
        last for `stage` (page_hints), else 40,000 divided by the characters per sample row of the preview, else
        DEFAULT_PAGE; it is halved only when a page still comes back as a preview. Nothing is asked past
        `total_rows` when it is known."""
        page = page or self.page_hints.get(stage) or page_size_for(sample_rows or []) or DEFAULT_PAGE
        offset = 0
        while total_rows is None or offset < total_rows:
            res = None
            while True:
                sql = (f"SELECT * FROM (SELECT *, row_number() OVER (ORDER BY {order_by}) AS rn "
                       f"FROM {result_set_id}) ORDER BY rn LIMIT {page} OFFSET {offset}")
                res = self.select(sql)
                if not res.preview_only:
                    break
                if page <= MIN_PAGE:
                    raise KeenableError(
                        f"result set {result_set_id} page at offset {offset} is preview-only "
                        f"even with page size {page}", retryable=False)
                page = max(MIN_PAGE, page // 2)
                log.info("key=%s page preview-only, halving page size to %d", self.label, page)
            if stage:
                KeenableClient.page_hints[stage] = page
            rows = res.rows or []
            if not rows:
                return
            for r in rows:
                r.pop("rn", None)
            yield offset, rows, res.result_set_id
            offset += len(rows)
            if len(rows) < page:
                return
