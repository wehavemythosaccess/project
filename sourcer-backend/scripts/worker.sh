#!/bin/sh
# Run the worker (python -m sourcer serve) from worker/ with the environment loaded from .env.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$here/..
[ -f "$root/.env" ] || { echo "missing $root/.env: copy .env.example and fill it in" >&2; exit 1; }
set -a; . "$root/.env"; set +a
# Use the token saved by worker-identity.sh when STDB_TOKEN is not set.
STATE_DIR=${SOURCER_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/sourcer}
if [ -z "${STDB_TOKEN:-}" ] && [ -s "$STATE_DIR/worker-token" ]; then
  STDB_TOKEN=$(cat "$STATE_DIR/worker-token")
fi
export STDB_TOKEN
cd "$root/worker"
exec "${PYTHON:-python3}" -m sourcer serve
