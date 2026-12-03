#!/usr/bin/env python3
"""Minimal client for the Keenable SELECT MCP server.

  ksel.py run  <file.sql> [--tag NAME] [--preview]   run one SELECT, save full response
  ksel.py rows <out/NAME.json>                       print the rows of a saved response as JSON
  ksel.py tools                                      list the server's tools
  ksel.py ledger                                     summarise queries run so far

Each successful `run` costs $0.10. Responses go to out/<tag>.json, every call is
appended to ledger.jsonl. The key is read from a file and never printed.
"""
import json, os, sys, time, urllib.request, urllib.error

HERE = os.path.dirname(os.path.abspath(__file__))
KEYFILE = os.environ.get("KEENABLE_KEY_FILE", "")
URL = "https://select.keenable.ai/mcp"
OUT = os.path.join(HERE, "out")
LEDGER = os.path.join(HERE, "ledger.jsonl")


EXTRA_KEYS = os.environ.get("KEENABLE_EXTRA_KEYS", "")
KIDX = int(os.environ.get("KIDX", "0"))


def load_key():
    """KIDX=0 is the original key; 1..4 are the extra organisations' keys (one per line)."""
    keys = [open(KEYFILE).read().strip()]
    if os.path.exists(EXTRA_KEYS):
        keys += [l.strip() for l in open(EXTRA_KEYS) if l.strip()]
    return keys[KIDX]


class Session:
    def __init__(self):
        self.key = load_key()
        self.sid = None
        self.rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                                "clientInfo": {"name": "select-client", "version": "1.0"}}, 1)
        self.rpc("notifications/initialized")

    def rpc(self, method, params=None, id_=None, timeout=60):
        body = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            body["params"] = params
        if id_ is not None:
            body["id"] = id_
        h = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream",
             "X-API-Key": self.key}
        if self.sid:
            h["Mcp-Session-Id"] = self.sid
        req = urllib.request.Request(URL, data=json.dumps(body).encode(), headers=h, method="POST")
        r = urllib.request.urlopen(req, timeout=timeout)
        self.sid = r.headers.get("Mcp-Session-Id") or self.sid
        raw = r.read().decode()
        if id_ is None:
            return None
        if r.headers.get("Content-Type", "").startswith("text/event-stream"):
            msgs = [json.loads(l[5:]) for l in raw.splitlines() if l.startswith("data:") and l[5:].strip()]
            msgs = [m for m in msgs if m.get("id") == id_]
            return msgs[-1] if msgs else {"raw": raw[:2000]}
        return json.loads(raw)


def log(entry):
    with open(LEDGER, "a") as f:
        f.write(json.dumps(entry) + "\n")


def run(sqlfile, tag, preview):
    q = open(sqlfile).read()
    os.makedirs(OUT, exist_ok=True)
    res, t0 = None, time.time()
    for attempt in range(6):
        try:
            res = Session().rpc("tools/call", {"name": "select",
                                               "arguments": {"query": q, "show_preview": preview}}, 3, timeout=int(os.environ.get("KSEL_TIMEOUT", "400")))
            break
        except urllib.error.HTTPError as e:
            body = e.read().decode()[:600]
            print(f"HTTP {e.code}: {body}", file=sys.stderr)
            if e.code in (429, 503) and attempt < 5:
                wait = int(e.headers.get("Retry-After") or 20 * (attempt + 1))
                time.sleep(min(wait, 120))
                continue
            log({"tag": tag, "kidx": KIDX, "ok": False, "http": e.code, "t": time.strftime("%H:%M:%S")})
            sys.exit(1)
    secs = round(time.time() - t0)
    json.dump(res, open(os.path.join(OUT, tag + ".json"), "w"), indent=1)
    r = res.get("result", {}) if isinstance(res, dict) else {}
    meta = (r.get("_meta") or {}).get("webql_result") or {}
    is_err = bool(r.get("isError")) or "error" in res
    notes = [n.get("text") for n in meta.get("notes", [])]
    log({"tag": tag, "kidx": KIDX, "ok": not is_err, "secs": secs, "rs": meta.get("result_set_id"),
         "rows": meta.get("total_rows"), "full": "rows" in meta, "t": time.strftime("%H:%M:%S")})
    print(f"## {tag}: {'ERROR' if is_err else 'ok'} in {secs}s  result_set_id={meta.get('result_set_id')} "
          f"total_rows={meta.get('total_rows')} full_rows_returned={'rows' in meta}")
    for n in notes:
        print("NOTE:", n)
    if "error" in res:
        print("RPC ERROR:", json.dumps(res["error"])[:3000])
    for c in r.get("content", []):
        if c.get("type") == "text":
            print(c["text"][:int(os.environ.get("KSEL_PRINT", "4000"))])


def rows(path):
    meta = json.load(open(path))["result"]["_meta"]["webql_result"]
    if "rows" not in meta:
        print("preview only (table too large) - re-query the result set id with LIMIT/OFFSET or fewer columns",
              file=sys.stderr)
        json.dump(meta.get("preview", {}).get("sample_rows", []), sys.stdout, indent=1)
    else:
        json.dump(meta["rows"], sys.stdout, indent=1)


def ledger():
    es = [json.loads(l) for l in open(LEDGER)] if os.path.exists(LEDGER) else []
    ok = [e for e in es if e.get("ok")]
    print(f"{len(es)} calls, {len(ok)} successful, approx ${0.10 * len(ok):.2f}")
    for e in es:
        print(e)


if __name__ == "__main__":
    a = sys.argv[1:]
    if not a:
        sys.exit(__doc__)
    if a[0] == "run":
        tag = a[a.index("--tag") + 1] if "--tag" in a else os.path.splitext(os.path.basename(a[1]))[0]
        run(a[1], tag, "--preview" in a)
    elif a[0] == "rows":
        rows(a[1])
    elif a[0] == "tools":
        print(json.dumps(Session().rpc("tools/list", {}, 2), indent=1))
    elif a[0] == "ledger":
        ledger()
