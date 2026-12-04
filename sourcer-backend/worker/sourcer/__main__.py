"""python -m sourcer serve | run --bom FILE [--run-id ID] [--name NAME] | risk | chat | demo --file FILE [--dry-run]"""
from __future__ import annotations

import argparse
import logging
import os
import sys
import time
from pathlib import Path

log = logging.getLogger("sourcer")


def _die(message: str) -> None:
    print(f"sourcer: {message}", file=sys.stderr)
    sys.exit(2)


def _setup():
    from .config import Config, ConfigError
    missing = []
    if not (os.environ.get("KEENABLE_API_KEYS", "").strip() or os.environ.get("KEENABLE_KEYS_FILE", "").strip()):
        missing.append("KEENABLE_API_KEYS (or KEENABLE_KEYS_FILE)")
    if not os.environ.get("STDB_TOKEN", "").strip():
        missing.append("STDB_TOKEN")
    if not os.environ.get("SOURCER_ANCHOR_RESULT_SET", "").strip():
        missing.append("SOURCER_ANCHOR_RESULT_SET")
    if missing:
        _die("missing required environment variables: " + ", ".join(missing))
    try:
        cfg = Config.from_env()
        per_key = int(os.environ.get("KEENABLE_MAX_PARALLEL_PER_KEY", "").strip() or 8)
    except (ConfigError, ValueError) as e:
        _die(str(e))
    from .keys import load_keys
    from .pool import KeyPool
    from .stdb import Stdb
    try:
        keys = load_keys()
    except Exception as e:                      # noqa: BLE001 - message from load_keys never holds a key
        _die(f"could not load the API keys: {e}")
    if not keys:
        _die("no API keys found")
    pool = KeyPool(keys, max_parallel_per_key=per_key)
    stdb = Stdb(base=os.environ.get("STDB_URL", "").strip() or "http://127.0.0.1:3000",
                db=os.environ.get("STDB_DB", "").strip() or "sourcer",
                token=os.environ["STDB_TOKEN"].strip())
    return cfg, pool, stdb


def _risk() -> int:
    """Risk worker: needs only the database token and the Verda inference key."""
    missing = [n for n in ("STDB_TOKEN", "VERDA_INFERENCE_API_KEY") if not os.environ.get(n, "").strip()]
    if missing:
        _die("missing required environment variables: " + ", ".join(missing))
    from .risk import RiskWorker
    from .stdb import Stdb
    from .verda import Verda
    try:
        poll = float(os.environ.get("RISK_POLL_INTERVAL_S", "").strip() or 5)
        max_tokens = int(os.environ.get("RISK_MAX_TOKENS", "").strip() or 32000)
    except ValueError as e:
        _die(f"RISK_POLL_INTERVAL_S and RISK_MAX_TOKENS must be numbers: {e}")
    stdb = Stdb(base=os.environ.get("STDB_URL", "").strip() or "http://127.0.0.1:3000",
                db=os.environ.get("STDB_DB", "").strip() or "sourcer",
                token=os.environ["STDB_TOKEN"].strip())
    worker = RiskWorker(stdb, Verda(), poll_interval=poll, max_tokens=max_tokens,
                        reasoning_effort=os.environ.get("VERDA_REASONING_EFFORT", "").strip() or None,
                        auto_runs=os.environ.get("RISK_AUTO_RUNS", "").strip() != "0")
    try:
        worker.serve()
    except KeyboardInterrupt:
        log.info("stopping")
    return 0


def _chat() -> int:
    """Part chat worker: needs only the database token and the Verda inference key."""
    missing = [n for n in ("STDB_TOKEN", "VERDA_INFERENCE_API_KEY") if not os.environ.get(n, "").strip()]
    if missing:
        _die("missing required environment variables: " + ", ".join(missing))
    from .part_chat import ChatWorker
    from .stdb import Stdb
    from .verda import Verda
    try:
        poll = float(os.environ.get("PART_CHAT_POLL_INTERVAL_S", "").strip() or 1)
        workers = int(os.environ.get("PART_CHAT_WORKERS", "").strip() or 4)
        timeout = float(os.environ.get("PART_CHAT_TIMEOUT_S", "").strip() or 120)
        max_tokens = int(os.environ.get("PART_CHAT_MAX_TOKENS", "").strip() or 6000)
    except ValueError as e:
        _die(f"PART_CHAT_POLL_INTERVAL_S, PART_CHAT_WORKERS, PART_CHAT_TIMEOUT_S and PART_CHAT_MAX_TOKENS "
             f"must be numbers: {e}")
    stdb = Stdb(base=os.environ.get("STDB_URL", "").strip() or "http://127.0.0.1:3000",
                db=os.environ.get("STDB_DB", "").strip() or "sourcer",
                token=os.environ["STDB_TOKEN"].strip())
    worker = ChatWorker(stdb, Verda(timeout=timeout), poll_interval=max(poll, 0.5), workers=max(workers, 1),
                        timeout=timeout, max_tokens=max_tokens)
    try:
        worker.serve()
    except KeyboardInterrupt:
        log.info("stopping")
    return 0


def _demo(args) -> int:
    """Load a recorded demo run (demo.py). Needs only the database token: no Keenable key, no query is made."""
    from datetime import datetime, timezone
    from . import demo
    from .stdb import ReducerError, Stdb
    try:
        ds = demo.read(args.file)
    except (demo.DemoError, OSError, ValueError) as e:
        _die(f"cannot read the demo dataset: {e}")
    today = datetime.now(timezone.utc).date()
    run_id = args.run_id or "demo-" + Path(args.file).stem.lower().replace("_", "-")
    summary = demo.describe(ds, today)
    base = os.environ.get("STDB_URL", "").strip() or "http://127.0.0.1:3000"
    db = os.environ.get("STDB_DB", "").strip() or "sourcer"
    print(f"demo run {run_id}: {summary['lines']} lines, {summary['queries']} queries, rows per stage "
          f"{summary['rows_per_stage']}")
    print(f"target: {base} database {db}" + ("  (dry run, nothing is written)" if args.dry_run else ""))
    if args.dry_run:
        return 0
    if not os.environ.get("STDB_TOKEN", "").strip():
        _die("missing required environment variable: STDB_TOKEN")
    stdb = Stdb(base=base, db=db, token=os.environ["STDB_TOKEN"].strip())
    try:
        written = demo.upload(ds, stdb, run_id, replace=args.replace, today=today)
        cached = demo.cached_lines(stdb, run_id)
    except (demo.DemoError, ReducerError) as e:
        _die(str(e))
    print(f"written: {written['queries']} queries, {written['rows']} rows; {cached} of {summary['lines']} lines "
          f"are in the line cache (served for {os.environ.get('SOURCER_CACHE_TTL_S', '86400')} s by default)")
    return 0


def _resolve(args) -> int:
    """Offline check of the resolve step: the lines as the pipeline would get them, as JSON on stdout."""
    import json
    from . import resolve
    from .bom import BomError, guess_kind, read_bom
    lines = []
    if args.bom:
        try:
            lines = read_bom(args.bom)
        except (BomError, OSError, ValueError) as e:
            _die(f"cannot read the BOM: {e}")
    for text in args.line:
        mpn, _, desc = text.partition("|")
        lines.append({"line_id": len(lines) + 1, "mpn": mpn.strip(), "description": desc.strip() or None,
                      "qty_per_board": 1, "kind": guess_kind(mpn, desc.strip() or None)})
    if not lines:
        _die("give --bom or --line")
    res, summary = resolve.resolve(lines, args.timeout)
    log.info("resolve: %s", summary)
    for x in resolve.apply(lines, res):
        print(json.dumps({k: x.get(k) for k in ("line_id", "mpn", "description", "kind", "route", "resolve")},
                         ensure_ascii=False))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="sourcer")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("serve", help="poll the database for queued runs and run them")
    sub.add_parser("risk", help="analyse runs, order lines and suppliers with Verda inference")
    sub.add_parser("chat", help="answer the schematic part chat with Verda inference")
    d = sub.add_parser("demo", help="load a recorded demo run into the database, and so into the line cache")
    d.add_argument("--file", required=True, help="demo dataset (.json), see CONTRACT.md, 'Demo data'")
    d.add_argument("--run-id", help="default: demo-<file name>")
    d.add_argument("--replace", action="store_true", help="delete an existing run of that id first")
    d.add_argument("--dry-run", action="store_true", help="read the file and print what would be written")
    r = sub.add_parser("resolve", help="resolve BOM lines with the model and print the result (no search, no database)")
    r.add_argument("--bom", help="BOM file (.csv with header, or .json list of objects)")
    r.add_argument("--line", action="append", default=[],
                   help="one line as 'part number' or 'part number|description' (repeatable)")
    r.add_argument("--timeout", type=float, default=float(os.environ.get("SOURCER_RESOLVE_TIMEOUT_S") or 20),
                   help="seconds (default SOURCER_RESOLVE_TIMEOUT_S or 20)")
    p = sub.add_parser("run", help="run one BOM in the foreground")
    p.add_argument("--bom", required=True, help="BOM file (.csv with header, or .json list of objects)")
    p.add_argument("--run-id", help="default: run-<UTC timestamp>")
    p.add_argument("--name", help="BOM name, default: the file name without extension")
    args = parser.parse_args(argv)

    logging.basicConfig(stream=sys.stderr, level=logging.INFO,
                        format="%(asctime)s %(levelname)s %(threadName)s %(name)s: %(message)s")

    if args.command == "risk":
        return _risk()
    if args.command == "chat":
        return _chat()
    if args.command == "demo":
        return _demo(args)
    if args.command == "resolve":
        return _resolve(args)

    lines = None
    if args.command == "run":
        from .bom import BomError, read_bom
        try:
            lines = read_bom(args.bom)
        except (BomError, OSError, ValueError) as e:
            _die(f"cannot read the BOM: {e}")
    cfg, pool, stdb = _setup()

    if args.command == "serve":
        from .service import serve
        serve(pool, stdb, cfg)
        return 0

    from . import pipeline
    from .stdb import RunQueue
    run_id = args.run_id or time.strftime("run-%Y%m%d-%H%M%S", time.gmtime())
    name = args.name or Path(args.bom).stem
    shards = pipeline.make_shards(lines, pool.labels, cfg.max_shards)
    RunQueue(stdb).create_run(run_id, name, len(lines), cfg.build_qty, cfg.destination, shards, "cli")
    log.info("run %s: %d lines, %d shards", run_id, len(lines), len(shards))
    try:
        failed = pipeline.run(run_id, lines, pool, stdb, cfg)
    except KeyboardInterrupt:
        log.error("interrupted, shards finished as failed")
        return 130
    if failed:
        log.error("failed shards: %s", ", ".join(failed))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
