"""Write side of the pipeline: push Keenable responses into SpacetimeDB as they arrive.

Python stdlib only. Calls reducers over SpacetimeDB's HTTP API
(POST /v1/database/<db>/call/<reducer>, JSON body, Bearer token of the orchestrator identity).

Wire conventions learned on SpacetimeDB 2.17.0:
  * field names are snake_case on the wire (module declares camelCase, server converts);
  * option values must be {"some": v} / {"none": []}; plain null is rejected;
  * a SenderError thrown by a reducer comes back as HTTP 530 with the message as body;
  * argument / JSON shape errors come back as HTTP 400.

Every call is idempotent by construction (deterministic query keys, row ids = query_key#row_idx,
begin_query ignores a duplicate, ingest of an already seen page upserts identical rows),
so transport errors and 5xx/504 are simply retried.
"""
import hashlib
import json
import time
import urllib.error
import urllib.request


def opt(v):
    return {"none": []} if v is None else {"some": v}


class ReducerError(Exception):
    pass


class Stdb:
    def __init__(self, base="http://127.0.0.1:3900", db="bomstream", token_file=None, token=None):
        self.base, self.db = base.rstrip("/"), db
        self.token = token or json.load(open(token_file))["token"]
        self.timings = []  # (reducer, seconds, request_bytes)

    def call(self, reducer, args, retries=5):
        body = json.dumps(args, separators=(",", ":")).encode()
        url = f"{self.base}/v1/database/{self.db}/call/{reducer}"
        for attempt in range(retries + 1):
            req = urllib.request.Request(url, data=body, method="POST", headers={
                "Content-Type": "application/json", "Authorization": f"Bearer {self.token}"})
            t = time.time()
            try:
                with urllib.request.urlopen(req, timeout=60) as r:
                    r.read()
                self.timings.append((reducer, time.time() - t, len(body)))
                return
            except urllib.error.HTTPError as e:
                msg = e.read().decode(errors="replace")[:500]
                if e.code in (400, 401, 403, 404, 413, 530):  # caller's fault: do not retry
                    raise ReducerError(f"{reducer}: HTTP {e.code}: {msg}") from None
                err = f"HTTP {e.code}: {msg}"
            except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
                err = repr(e)
            if attempt == retries:
                raise ReducerError(f"{reducer}: gave up after {retries + 1} attempts: {err}")
            time.sleep(min(2 ** attempt, 20))

    def sql(self, query):
        req = urllib.request.Request(f"{self.base}/v1/database/{self.db}/sql", data=query.encode(), method="POST",
                                     headers={"Authorization": f"Bearer {self.token}"})
        with urllib.request.urlopen(req, timeout=60) as r:
            res = json.loads(r.read())[0]
        names = [e["name"]["some"] for e in res["schema"]["elements"]]
        return [dict(zip(names, row)) for row in res["rows"]]


class RunWriter:
    """What the orchestrator calls around each Keenable query of one shard."""

    REDUCER = {"S0": "ingest_seed", "S1": "ingest_prelim", "S3": "ingest_offers", "S4": "ingest_verdicts",
               "S5": "ingest_alternatives", "S6": "ingest_offers", "S6V": "ingest_verdicts"}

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
             page_result_set_id="", preview_only=False, notes=(), duration_ms=None, cost_usd=0.10):
        meta = {"page_no": page_no, "offset": offset, "is_last": is_last, "total_rows": opt(total_rows),
                "result_set_id": result_set_id, "page_result_set_id": page_result_set_id,
                "preview_only": preview_only, "notes": list(notes), "duration_ms": opt(duration_ms),
                "cost_usd": cost_usd, "sent_at_ms": time.time() * 1000}
        args = {"run_id": self.run_id, "query_key": qk, "meta": meta, "rows": rows}
        if stage in ("S3", "S6", "S4", "S6V"):
            args["stage"] = stage
        self.s.call(self.REDUCER[stage], args)

    def fail(self, qk, error, duration_ms=None, notes=()):
        self.s.call("fail_query", {"run_id": self.run_id, "query_key": qk, "error": error,
                                   "duration_ms": opt(duration_ms), "notes": list(notes)})

    def finish(self, status="done", error=None):
        self.s.call("finish_shard", {"run_id": self.run_id, "shard_label": self.shard, "status": status,
                                     "error": opt(error)})


def keenable_meta(response):
    """Pull result_set_id, total_rows, rows (or None if preview-only) and notes out of a raw ksel response."""
    m = response["result"]["_meta"]["webql_result"]
    return {"result_set_id": m.get("result_set_id") or "", "total_rows": m.get("total_rows"),
            "rows": m.get("rows"), "notes": [n.get("text", "") for n in m.get("notes", [])]}
