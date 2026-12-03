#!/bin/sh
# Queue a run from a CSV BOM by calling the upload_bom_csv reducer over HTTP, as the frontend does. Prints the run id.
# Sends STDB_TOKEN, or the worker token that worker-identity.sh stored, as the bearer token: a database with
# AUTH_ISSUERS set refuses anonymous calls. Without either the call is anonymous.
set -eu
root="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$root/.env" ] && { set -a; . "$root/.env"; set +a; }
csv_file="${1:?usage: upload-bom.sh FILE.csv [build_qty] [destination]}"
: "${STDB_URL:=http://127.0.0.1:3000}" "${STDB_DB:=sourcer}"
token_file="${SOURCER_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/sourcer}/worker-token"
[ -z "${STDB_TOKEN:-}" ] && [ -s "$token_file" ] && STDB_TOKEN="$(cat "$token_file")"
run_id="$(python3 -c 'import uuid; print(uuid.uuid4())')"
python3 - "$csv_file" "$run_id" "${2:-${SOURCER_BUILD_QTY:-10}}" "${3:-${SOURCER_DESTINATION:-FI}}" <<'PY' |
import json, os, sys
path, run_id, qty, dest = sys.argv[1:5]
print(json.dumps({"run_id": run_id, "bom_name": os.path.basename(path), "csv": open(path, encoding="utf-8-sig").read(),
                  "build_qty": int(qty), "destination": dest}))
PY
curl -sS --fail-with-body -X POST "$STDB_URL/v1/database/$STDB_DB/call/upload_bom_csv" \
  -H "Content-Type: application/json" ${STDB_TOKEN:+-H "Authorization: Bearer $STDB_TOKEN"} --data-binary @- >/dev/null
echo "$run_id"
