#!/bin/sh
# Generate the TypeScript client bindings from the module into the directory given as first argument (default ./module_bindings).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$here/..
SPACETIME_BIN=${SPACETIME_BIN:-spacetime}
# The generator builds the module, so its dependencies must be installed.
[ -d "$root/module/node_modules" ] || (cd "$root/module" && npm install)
# --lang, --out-dir, --module-path and --yes are in `spacetime generate --help` (2.17.0).
"$SPACETIME_BIN" generate --lang typescript --out-dir "${1:-$root/module_bindings}" --module-path "$root/module" --yes
