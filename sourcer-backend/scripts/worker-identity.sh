#!/bin/sh
# Create (first run) or show the SpacetimeDB identity the worker writes with; never touches Keenable keys.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
[ -f "$here/../.env" ] && { set -a; . "$here/../.env"; set +a; }
STDB_URL=${STDB_URL:-http://127.0.0.1:3000}
STATE_DIR=${SOURCER_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/sourcer}
ID_FILE=$STATE_DIR/worker-identity
TOKEN_FILE=$STATE_DIR/worker-token

if [ ! -s "$ID_FILE" ] || [ ! -s "$TOKEN_FILE" ]; then
  umask 077
  mkdir -p "$STATE_DIR"
  # POST /v1/identity returns {"identity": "...", "token": "..."} (HTTP API docs, /v1/identity).
  reply=$(curl -fsS -X POST "$STDB_URL/v1/identity")
  printf '%s' "$reply" | python3 -c 'import json,sys; print(json.load(sys.stdin)["identity"])' > "$ID_FILE"
  printf '%s' "$reply" | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' > "$TOKEN_FILE"
  echo "created a new worker identity"
fi

echo "worker identity: $(cat "$ID_FILE")"
echo "token file:      $TOKEN_FILE (mode 600, do not commit)"
echo
echo "publish.sh reads the identity from that file. For the worker, export the token:"
echo "  export STDB_TOKEN=\"\$(cat $TOKEN_FILE)\""
echo "(worker.sh does this for you when STDB_TOKEN is not set.)"
echo "A token is only valid on the server that issued it; make a new one if you reset the database server."
