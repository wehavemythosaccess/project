#!/usr/bin/env bash
# Exports the sample board to public/sample/board.glb for the 3D view on the landing page.
# Uses the kicad-cli export service on Verda (studio/server, PR #6), so no local KiCad is needed.
# Run from web/ with VERDA_PCB_EXPORT_URL and VERDA_INFERENCE_KEY set (see studio/server/.env).
# Output is committed, because Vercel builds from web/ and cannot see test-subject/.
set -euo pipefail
: "${VERDA_PCB_EXPORT_URL:?set VERDA_PCB_EXPORT_URL}" "${VERDA_INFERENCE_KEY:?set VERDA_INFERENCE_KEY}"
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT

(cd ../test-subject/source && zip -qr "$TMP/board.zip" omodri_laas.kicad_pcb 3D)
curl -sf -X POST "$VERDA_PCB_EXPORT_URL/export?copper=pads" \
  -H "Authorization: Bearer $VERDA_INFERENCE_KEY" \
  --data-binary @"$TMP/board.zip" -o "$TMP/raw.glb"

# Drop the copper/mask/silk layers (the view draws the Gerber artwork) and meshopt-compress.
npm i --silent --no-save --prefix "$TMP" @gltf-transform/core@4 @gltf-transform/extensions@4 @gltf-transform/functions@4 meshoptimizer@0.22
cp scripts/slim-board-glb.mjs "$TMP/"
node "$TMP/slim-board-glb.mjs" "$TMP/raw.glb" public/sample/board.glb
ls -lh "$TMP/raw.glb" public/sample/board.glb
