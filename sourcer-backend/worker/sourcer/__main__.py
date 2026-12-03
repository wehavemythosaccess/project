"""python -m sourcer serve | run --bom FILE [--run-id ID] [--name NAME]"""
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
        per_key = int(os.environ.get("KEENABLE_MAX_PARALLEL_PER_KEY", "").strip() or 2)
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


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="sourcer")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("serve", help="poll the database for queued runs and run them")
    p = sub.add_parser("run", help="run one BOM in the foreground")
    p.add_argument("--bom", required=True, help="BOM file (.csv with header, or .json list of objects)")
    p.add_argument("--run-id", help="default: run-<UTC timestamp>")
    p.add_argument("--name", help="BOM name, default: the file name without extension")
    args = parser.parse_args(argv)

    logging.basicConfig(stream=sys.stderr, level=logging.INFO,
                        format="%(asctime)s %(levelname)s %(threadName)s %(name)s: %(message)s")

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
