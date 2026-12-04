#!/bin/sh
# Refresh the web app's copies of the module: the TypeScript client bindings
# (web/lib/sourcer/module_bindings/) and the two shared sources the web app imports,
# module/src/assemble.ts and module/src/pricing.ts (web/lib/sourcer/). Vercel builds web/ on its
# own, so these are copies; never edit them there. `--check` only reports copies that differ.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$here/..
web=$root/../web/lib/sourcer
SPACETIME_BIN=${SPACETIME_BIN:-spacetime}
header() {
  printf '%s\n' "// COPY of sourcer-backend/module/src/$1, made by sourcer-backend/scripts/generate-bindings.sh." \
    "// Do not edit here: change the original and run the script again." ""
}
copy() { { header "$1"; cat "$root/module/src/$1"; } > "$2"; }

if [ "${1:-}" = "--check" ]; then
  status=0
  for f in assemble.ts pricing.ts; do
    { header "$f"; cat "$root/module/src/$f"; } | cmp -s - "$web/$f" || { echo "web/lib/sourcer/$f differs from module/src/$f" >&2; status=1; }
  done
  exit $status
fi

# The generator builds the module, so its dependencies must be installed.
[ -d "$root/module/node_modules" ] || (cd "$root/module" && npm install)
# --lang, --out-dir, --module-path and --yes are in `spacetime generate --help` (2.17.0).
"$SPACETIME_BIN" generate --lang typescript --out-dir "$web/module_bindings" --module-path "$root/module" --yes
copy assemble.ts "$web/assemble.ts"
copy pricing.ts "$web/pricing.ts"
