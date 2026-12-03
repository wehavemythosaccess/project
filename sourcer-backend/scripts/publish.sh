#!/bin/sh
# Extra arguments go to `spacetime publish`; a schema change that cannot migrate needs: --delete-data=on-conflict --yes=delete-data,break-clients
# Install module dependencies, publish the module to STDB_DB on STDB_URL, set INGEST_IDENTITIES to the worker identity.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$here/..
[ -f "$root/.env" ] && { set -a; . "$root/.env"; set +a; }
SPACETIME_BIN=${SPACETIME_BIN:-spacetime}
STDB_URL=${STDB_URL:-http://127.0.0.1:3000}
STDB_DB=${STDB_DB:-sourcer}
STATE_DIR=${SOURCER_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/sourcer}

# The worker identity comes from WORKER_IDENTITY or from the file worker-identity.sh wrote.
if [ -z "${WORKER_IDENTITY:-}" ]; then
  [ -s "$STATE_DIR/worker-identity" ] || { echo "no worker identity: run scripts/worker-identity.sh first" >&2; exit 1; }
  WORKER_IDENTITY=$(cat "$STATE_DIR/worker-identity")
fi

(cd "$root/module" && npm install)

# The module declares INGEST_IDENTITIES in its schema; publish stores the shell variable as the database
# environment (checked on 2.17.0, also when republishing an existing database).
export INGEST_IDENTITIES=$WORKER_IDENTITY
# --server (name or URL), --module-path and --yes=<prompt list> are in `spacetime publish --help` (2.17.0).
"$SPACETIME_BIN" publish "$STDB_DB" --server "$STDB_URL" --module-path "$root/module" --yes=skip-login,remote "$@"

echo "published $STDB_DB on $STDB_URL; stored environment:"
# Show the stored environment so INGEST_IDENTITIES can be checked (`spacetime env list --server` per --help).
"$SPACETIME_BIN" env list "$STDB_DB" --server "$STDB_URL" || true
