"""Write side of the pipeline: push Keenable responses into SpacetimeDB as they arrive.

Python stdlib only. Calls reducers over SpacetimeDB's HTTP API
(POST /v1/database/<db>/call/<reducer>, JSON body, Bearer token of the worker identity).

Configuration comes from the environment (STDB_URL, STDB_DB, STDB_TOKEN); constructor
arguments override it. The token is never logged and never part of an error message.

Wire conventions learned on SpacetimeDB 2.17.0:
  * field names are snake_case on the wire (module declares camelCase, server converts);
  * option values must be {"some": v} / {"none": []}; plain null is rejected;
  * a SenderError thrown by a reducer comes back as HTTP 530 with the message as body;
  * argument / JSON shape errors come back as HTTP 400;
  * the SQL endpoint returns positional rows plus a schema; options are [0, v] / [1, []].

Every call is idempotent by construction (deterministic query keys, row ids = query_key#row_idx,
begin_query ignores a duplicate, ingest of an already seen page upserts identical rows),
so transport errors and 5xx/504 are simply retried.
"""
import hashlib
import json
import logging
import os
import time
import urllib.error
import urllib.request

log = logging.getLogger("sourcer.stdb")

DEFAULT_URL = "http://127.0.0.1:3000"
DEFAULT_DB = "sourcer"
NO_RETRY = (400, 401, 403, 404, 413, 530)  # caller's fault: do not retry


def opt(v):
    return {"none": []} if v is None else {"some": v}


class ReducerError(Exception):
    """A call or query failed. `status` is the HTTP status (None for transport errors),
    `message` the server's body (HTTP 530: the reducer's own error message)."""

    def __init__(self, text, status=None, message=""):
        super().__init__(text)
        self.status, self.message = status, message


# ---------------------------------------------------------------- SQL result decoding

def _type_tag(t):
    """('Sum', body) for {"Sum": body}; ('String', []) etc. Tolerates a bare string tag."""
    if isinstance(t, dict) and len(t) == 1:
        return next(iter(t.items()))
    if isinstance(t, str):
        return t, None
    return None, None


def _name(x):
    """Element/variant names come as {"some": "x"} or "x" (or {"none": []})."""
    if isinstance(x, dict):
        x = x.get("some", None)
    return x if isinstance(x, str) else None


def decode_value(v, t=None):
    """Decode one SQL-endpoint value into a plain Python value.

    With a type (the `algebraic_type` of the schema element) the decoding is exact:
    options become the value or None, other sums become the variant name (unit variants)
    or {"variant": name, "value": v}, products become dicts (lists if unnamed), arrays lists,
    wrappers like Timestamp / Identity (a product with a single `__x__` field) collapse to
    their inner value. Without a type the value is returned unchanged.
    """
    tag, body = _type_tag(t)
    if tag == "Sum" and isinstance(v, list) and len(v) == 2 and isinstance(v[0], int):
        variants = (body or {}).get("variants") or []
        if 0 <= v[0] < len(variants):
            var = variants[v[0]]
            vname, vtype = _name(var.get("name")), var.get("algebraic_type")
            if len(variants) == 2 and {_name(x.get("name")) for x in variants} == {"some", "none"}:
                return decode_value(v[1], vtype) if vname == "some" else None
            inner = decode_value(v[1], vtype)
            if inner in ([], {}, None):
                return vname if vname is not None else v[0]
            return {"variant": vname if vname is not None else v[0], "value": inner}
        return v
    if tag == "Product" and isinstance(v, list):
        els = (body or {}).get("elements") or []
        names = [_name(e.get("name")) for e in els]
        decoded = [decode_value(x, els[i].get("algebraic_type") if i < len(els) else None)
                   for i, x in enumerate(v)]
        if len(els) == 1 and names[0] and names[0].startswith("__"):
            return decoded[0]
        if els and all(names) and len(els) == len(v):
            return dict(zip(names, decoded))
        return decoded
    if tag == "Array" and isinstance(v, list):
        return [decode_value(x, body) for x in v]
    return v


def decode_sql_result(res):
    """One statement result of the SQL endpoint ({"schema": ..., "rows": [[...]]}) -> list of dicts."""
    els = ((res or {}).get("schema") or {}).get("elements") or []
    names = [_name(e.get("name")) or f"col{i}" for i, e in enumerate(els)]
    types = [e.get("algebraic_type") for e in els]
    out = []
    for row in (res or {}).get("rows") or []:
        out.append({names[i] if i < len(names) else f"col{i}":
                    decode_value(x, types[i] if i < len(types) else None) for i, x in enumerate(row)})
    return out


def _lit(s):
    """SQL string literal."""
    return "'" + str(s).replace("'", "''") + "'"


class Stdb:
    def __init__(self, base=None, db=None, token=None):
        self.base = (base or os.environ.get("STDB_URL") or DEFAULT_URL).rstrip("/")
        self.db = db or os.environ.get("STDB_DB") or DEFAULT_DB
        token = token or os.environ.get("STDB_TOKEN")
        if not token:
            raise ValueError("no SpacetimeDB token: set STDB_TOKEN or pass token=")
        self._token = token

    def __repr__(self):
        return f"Stdb(base={self.base!r}, db={self.db!r})"

    def _post(self, what, path, data, content_type, retries):
        url = f"{self.base}/v1/database/{self.db}/{path}"
        for attempt in range(retries + 1):
            headers = {"Authorization": f"Bearer {self._token}"}
            if content_type:
                headers["Content-Type"] = content_type
            req = urllib.request.Request(url, data=data, method="POST", headers=headers)
            try:
                with urllib.request.urlopen(req, timeout=60) as r:
                    return r.read()
            except urllib.error.HTTPError as e:
                msg = e.read().decode(errors="replace")[:500]
                if e.code in NO_RETRY:
                    raise ReducerError(f"{what}: HTTP {e.code}: {msg}", e.code, msg) from None
                err = f"HTTP {e.code}: {msg}"
            except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
                err = type(e).__name__ + ": " + str(getattr(e, "reason", e))
            if attempt == retries:
                raise ReducerError(f"{what}: gave up after {retries + 1} attempts: {err}")
            log.warning("%s failed (%s), retry %d/%d", what, err[:200], attempt + 1, retries)
            time.sleep(min(2 ** attempt, 20))

    def call(self, reducer, args, retries=5):
        body = json.dumps(args, separators=(",", ":"), allow_nan=False).encode()
        self._post(reducer, f"call/{reducer}", body, "application/json", retries)

    def sql(self, query, retries=3):
        """Run one SQL statement; rows come back as dicts with options/arrays/products decoded."""
        raw = self._post("sql", "sql", query.encode(), None, retries)
        res = json.loads(raw)
        return decode_sql_result(res[0] if isinstance(res, list) and res else None)


class RunQueue:
    """Run queue as seen by the worker: queued runs, their request lines, claiming, creating."""

    def __init__(self, stdb):
        self.s = stdb

    def queued_runs(self):
        """Queued runs, newest first (a stale queue must not keep a fresh upload waiting)."""
        rows = self.s.sql("SELECT * FROM run WHERE status = 'queued'")
        return sorted(rows, key=lambda r: int(r.get("created_at") or 0), reverse=True)

    def status_of(self, run_id):
        rows = self.s.sql(f"SELECT status FROM run WHERE run_id = {_lit(run_id)}")
        return rows[0].get("status") if rows else None

    def close(self, run_id, note):
        """Cancel a queued or running run (module close_run): status cancelled, unfinished shards failed."""
        self.s.call("close_run", {"run_id": run_id, "note": note})

    def running_runs(self):
        """Runs left in status running (by a worker process that has stopped; call at start-up only)."""
        rows = self.s.sql("SELECT * FROM run WHERE status = 'running'")
        return sorted(rows, key=lambda r: str(r.get("created_at", "")))

    def shards_of(self, run_id):
        """Shard specs of a run as stored: label, key_label, line_ids and the shard's status."""
        rows = self.s.sql(f"SELECT * FROM shard WHERE run_id = {_lit(run_id)}")
        return sorted(({"label": r["label"], "key_label": r["key_label"], "line_ids": list(r.get("line_ids") or []),
                        "status": r.get("status")} for r in rows), key=lambda r: (len(r["label"]), r["label"]))

    def request_lines(self, run_id):
        rows = self.s.sql(f"SELECT * FROM run_request_line WHERE run_id = {_lit(run_id)}")
        keep = ("line_id", "mpn", "qty_per_board", "description", "ref_price_usd", "kind")
        out = [{k: r.get(k) for k in keep} for r in rows]
        return sorted(out, key=lambda r: (r["line_id"] is None, r["line_id"] or 0))

    def seeded_lines(self, run_id):
        """The BOM lines as seeded (bom_line), for a run that has no request lines (created by the CLI)."""
        rows = self.s.sql(f"SELECT * FROM bom_line WHERE run_id = {_lit(run_id)}")
        keep = ("line_id", "mpn", "qty_per_board", "description", "ref_price_usd", "kind")
        return sorted(({k: r.get(k) for k in keep} for r in rows), key=lambda r: r["line_id"] or 0)

    def plan_cache(self, run_id, ttl_s):
        """Let the module mark the lines of a queued run that the line cache answers (results at most `ttl_s`
        seconds old) and return their line ids, ascending."""
        self.s.call("plan_cache", {"run_id": run_id, "ttl_s": int(ttl_s)})
        rows = self.s.sql(f"SELECT * FROM cached_line WHERE run_id = {_lit(run_id)}")
        return sorted(int(r["line_id"]) for r in rows)

    def claim(self, run_id, worker_id, shards):
        """Claim a queued run. False if the module refuses (already claimed / not queued)."""
        specs = [{"label": s["label"], "key_label": s["key_label"],
                  "line_ids": [int(x) for x in s["line_ids"]]} for s in shards]
        try:
            self.s.call("claim_run", {"run_id": run_id, "worker_id": worker_id, "shards": specs})
        except ReducerError as e:
            if e.status == 530:
                log.info("claim_run %s refused: %s", run_id, e.message[:200])
                return False
            raise
        return True

    def create_run(self, run_id, bom_name, n_lines, build_qty, destination, shards, note=""):
        """Create a run directly in status `running` (CLI `run`; the module's create_run reducer).
        Idempotent for the same shard labels, so a restart resumes. Serve mode uses claim() instead."""
        specs = [{"label": s["label"], "key_label": s["key_label"],
                  "line_ids": [int(x) for x in s["line_ids"]]} for s in shards]
        self.s.call("create_run", {"run_id": run_id, "bom_name": bom_name, "n_lines": int(n_lines),
                                   "build_qty": int(build_qty), "destination": str(destination),
                                   "shards": specs, "note": str(note)})

    # -- alternatives on request (module alt_request, CONTRACT.md "Alternatives on request")
    def alt_requests(self, status):
        """Alternatives requests in `status`, oldest first."""
        rows = self.s.sql(f"SELECT * FROM alt_request WHERE status = {_lit(status)}")
        return sorted(rows, key=lambda r: int(r.get("created_at") or 0))

    def alt_request(self, req_id):
        rows = self.s.sql(f"SELECT * FROM alt_request WHERE id = {_lit(req_id)}")
        return rows[0] if rows else None

    def run_row(self, run_id):
        rows = self.s.sql(f"SELECT * FROM run WHERE run_id = {_lit(run_id)}")
        return rows[0] if rows else None

    def claim_alternatives(self, req_id, worker_id):
        """Claim a queued request; returns its row as claimed (status running, or done when no line was left),
        or None when the module refuses (already claimed, run not finished)."""
        try:
            self.s.call("claim_alternatives", {"id": req_id, "worker_id": worker_id})
        except ReducerError as e:
            if e.status == 530:
                log.info("claim_alternatives %s refused: %s", req_id, e.message[:200])
                return None
            raise
        return self.alt_request(req_id)

    def finish_alternatives(self, req_id, status, error=""):
        self.s.call("finish_alternatives", {"id": req_id, "status": status, "error": str(error)[:1000]})


class RunWriter:
    """What the orchestrator calls around each Keenable query of one shard."""

    # ingested stage -> reducer
    REDUCER = {"S0": "ingest_seed", "S1": "ingest_prelim", "S3": "ingest_offers", "S3B": "ingest_offers",
               "S6": "ingest_offers", "S4": "ingest_verdicts", "S6V": "ingest_verdicts",
               "S5": "ingest_alternatives", "S8": "ingest_checks"}
    # reducers that take the stage as an argument
    STAGE_ARG = ("ingest_offers", "ingest_verdicts")
    # announced with begin(), closed with done(); no rows
    INTERMEDIATE = ("S1A", "S2", "S1G", "S2G", "S3R", "S3RA", "S3RB", "S3BR", "S3BRA", "S3BRB", "S5S", "S5P", "S5X", "S6C", "S6R", "S6RA", "S6RB", "S8R", "T0")

    def __init__(self, stdb, run_id, shard, key_label):
        self.s, self.run_id, self.shard, self.key_label = stdb, run_id, shard, key_label

    def query_key(self, stage, batch, attempt):
        return f"{self.run_id}/{self.shard}/{stage}/b{batch}/a{attempt}"

    def begin(self, stage, batch, attempt, line_ids, tag, sql_text):
        qk = self.query_key(stage, batch, attempt)
        self.s.call("begin_query", {
            "run_id": self.run_id, "shard_label": self.shard, "query_key": qk, "stage": stage, "batch": batch,
            "attempt": attempt, "key_label": self.key_label, "line_ids": list(line_ids), "tag": tag,
            "sql_sha": hashlib.sha256(sql_text.encode()).hexdigest()[:16], "sent_at_ms": time.time() * 1000})
        return qk

    def page(self, qk, stage, rows, *, page_no=0, offset=0, is_last=True, total_rows=None, result_set_id="",
             page_result_set_id="", preview_only=False, notes=(), duration_ms=None, cost_usd=0.10, n_queries=1):
        reducer = self.REDUCER.get(stage)
        if reducer is None:
            raise ValueError(f"stage {stage!r} has no rows to ingest (use done() for intermediate stages)")
        meta = {"page_no": page_no, "offset": offset, "is_last": is_last, "total_rows": opt(total_rows),
                "result_set_id": result_set_id, "page_result_set_id": page_result_set_id,
                "preview_only": preview_only, "notes": list(notes), "duration_ms": opt(duration_ms),
                "cost_usd": cost_usd, "n_queries": n_queries, "sent_at_ms": time.time() * 1000}
        args = {"run_id": self.run_id, "query_key": qk, "meta": meta, "rows": rows}
        if reducer in self.STAGE_ARG:
            args["stage"] = stage
        self.s.call(reducer, args)

    def done(self, qk, result_set_id="", total_rows=None, duration_ms=None, notes=(), cost_usd=0.10, n_queries=1):
        """Close an intermediate query (no rows ingested) so the frontend sees its progress."""
        self.s.call("finish_query", {"run_id": self.run_id, "query_key": qk, "result_set_id": result_set_id,
                                     "total_rows": opt(total_rows), "duration_ms": opt(duration_ms),
                                     "notes": list(notes), "cost_usd": cost_usd,
                                     "n_queries": n_queries})

    def fail(self, qk, error, duration_ms=None, notes=()):
        self.s.call("fail_query", {"run_id": self.run_id, "query_key": qk, "error": error,
                                   "duration_ms": opt(duration_ms), "notes": list(notes)})

    def finish(self, status="done", error=None):
        self.s.call("finish_shard", {"run_id": self.run_id, "shard_label": self.shard, "status": status,
                                     "error": opt(error)})
