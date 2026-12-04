#!/bin/bash
# Container entrypoint: start SpacetimeDB, publish the module, then start the workers.
# All state (server JWT keys, CLI owner token, database, worker identity) lives under
# SOURCER_DATA_DIR, a host volume. If SpacetimeDB or the worker exits, the container exits and
# docker restarts it.
set -euo pipefail

DATA=${SOURCER_DATA_DIR:-/data/sourcer}
ROOT=$DATA/stdb
STATE=$DATA/state
DB=${STDB_DB:-sourcer}
LISTEN=${STDB_LISTEN:-0.0.0.0:3000}
export STDB_URL=http://127.0.0.1:${LISTEN##*:} STDB_DB=$DB
mkdir -p "$ROOT" "$STATE"
chmod 700 "$DATA"
st() { spacetime --root-dir "$ROOT" "$@"; }
log() { echo "[entrypoint] $*"; }
ping_ok() { python3 -c "import urllib.request; urllib.request.urlopen('$STDB_URL/v1/ping', timeout=2)" 2>/dev/null; }
log "sourcer ${SOURCER_GIT_SHA:-unknown}, data in $DATA"

pids=()
shutdown() { log "stopping"; kill -TERM "${pids[@]}" 2>/dev/null || true; wait || true; exit 0; }
trap shutdown TERM INT

# 1. SpacetimeDB. Only the docker network reaches it; Caddy is the public side.
st start --listen-addr "$LISTEN" --non-interactive &
pids+=($!)
for _ in $(seq 120); do ping_ok && break; sleep 1; done
ping_ok || { log "spacetimedb did not come up"; exit 1; }
log "spacetimedb is up"

# 2. Worker identity, created once and kept on the volume.
if [ ! -s "$STATE/worker-identity" ] || [ ! -s "$STATE/worker-token" ]; then
  (umask 077; python3 - "$STDB_URL" "$STATE" <<'PY'
import json, sys, urllib.request
url, state = sys.argv[1:3]
reply = json.load(urllib.request.urlopen(urllib.request.Request(url + "/v1/identity", method="POST")))
open(state + "/worker-identity", "w").write(reply["identity"])
open(state + "/worker-token", "w").write(reply["token"])
PY
  )
  log "created worker identity $(cat "$STATE/worker-identity")"
fi

# 3. Publish the bundled module. The CLI's owner identity is in $ROOT/config/cli.toml, so it is the
# same on every start. SpacetimeDB migrates the schema itself (docs: databases/automatic-migrations):
# new tables, new columns at the end of a table with a default, changed or removed reducers and
# removed empty tables all go through. "break-clients" is confirmed because those changes only
# disconnect clients; it never removes rows (the server refuses to drop a table that has rows).
# There is no --delete-data, so a change SpacetimeDB cannot migrate (a column changed, removed or
# added without a default, a non-empty table removed) is refused: the database keeps serving the
# previous module with all its rows, the worker stays off and the container never becomes healthy.
# AUTH_ISSUERS (the Clerk issuer) turns the login requirement on; the module needs all three
# variables at publish, empty or not.
if INGEST_IDENTITIES=$(cat "$STATE/worker-identity") SERVICE_IDENTITIES=${SERVICE_IDENTITIES:-} \
  AUTH_ISSUERS=${AUTH_ISSUERS:-} st publish "$DB" \
  --server "$STDB_URL" --js-path /app/module/bundle.js \
  --yes=skip-login,remote,migrate,break-clients < /dev/null; then
  log "module published to $DB"
  if [ -n "${AUTH_ISSUERS:-}" ]; then log "callers need a token of: $AUTH_ISSUERS"
  else log "AUTH_ISSUERS IS NOT SET: the database accepts anonymous callers"; fi
  touch /tmp/ready
  published=1
else
  published=0
  log "PUBLISH FAILED, DATA KEPT: $DB still runs the previous module and the worker is not started."
  log "Change the schema in a form SpacetimeDB can migrate: sourcer-backend/deploy/README.md, \"Schema changes\"."
fi

# 4. Worker. Without Keenable keys or an anchor result set the database still runs, but runs stay queued.
# The recorded demo dataset (worker/sourcer/demo.py) is not loaded into this database unless
# SOURCER_DEMO=1 is set on purpose: its stock and prices are partly invented.
export SOURCER_DEMO=${SOURCER_DEMO:-0}
if [ "$published" = 0 ]; then
  :
elif [ -n "${KEENABLE_API_KEYS:-}${KEENABLE_KEYS_FILE:-}" ] && [ -n "${SOURCER_ANCHOR_RESULT_SET:-}" ]; then
  (cd /app/worker && STDB_TOKEN=$(cat "$STATE/worker-token") exec python3 -m sourcer serve) &
  pids+=($!)
  log "worker started"
else
  log "WORKER NOT STARTED: set KEENABLE_API_KEYS (or KEENABLE_KEYS_FILE) and SOURCER_ANCHOR_RESULT_SET"
fi

# 5. Risk worker (dashboard): needs a Verda inference key. Without it analyses stay queued.
if [ "$published" = 0 ]; then
  :
elif [ -n "${VERDA_INFERENCE_API_KEY:-}" ]; then
  (cd /app/worker && STDB_TOKEN=$(cat "$STATE/worker-token") exec python3 -m sourcer risk) &
  pids+=($!)
  log "risk worker started"
else
  log "RISK WORKER NOT STARTED: set VERDA_INFERENCE_API_KEY"
fi

# 6. Part chat worker (schematic page): same key, its own process so chats never wait behind analyses.
if [ "$published" = 0 ]; then
  :
elif [ -n "${VERDA_INFERENCE_API_KEY:-}" ]; then
  (cd /app/worker && STDB_TOKEN=$(cat "$STATE/worker-token") exec python3 -m sourcer chat) &
  pids+=($!)
  log "part chat worker started"
else
  log "PART CHAT WORKER NOT STARTED: set VERDA_INFERENCE_API_KEY"
fi

wait -n "${pids[@]}" || true
log "a process exited, stopping the container"
kill -TERM "${pids[@]}" 2>/dev/null || true
wait || true
exit 1
