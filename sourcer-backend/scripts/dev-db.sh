#!/bin/sh
# Start a local SpacetimeDB standalone instance (default port 3000, data kept outside the repo).
set -eu
SPACETIME_BIN=${SPACETIME_BIN:-spacetime}
STDB_PORT=${STDB_PORT:-3000}
STDB_DATA_DIR=${STDB_DATA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/sourcer/stdb}
mkdir -p "$STDB_DATA_DIR"
# --listen-addr and --data-dir are listed in `spacetime start --help` (2.17.0).
exec "$SPACETIME_BIN" start --listen-addr "127.0.0.1:$STDB_PORT" --data-dir "$STDB_DATA_DIR"
