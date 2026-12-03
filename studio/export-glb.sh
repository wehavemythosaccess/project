#!/usr/bin/env bash
# Regenerate studio/board.glb from the KiCad board.
# The board references KiCad 8 .wrl models; KiCad 10 only ships .step, and
# -D / --subst-models don't fix that, so we export from a rewritten temp copy.
#
# Env overrides:
#   KICAD_3DMODELS  KiCad stock 3D model dir (default: macOS KiCad.app)
#   MODELS_3D       dir with the board's custom models (${KIPRJMOD}/3D/*.stp)
#                   (default: test-subject/source/3D; missing is fine)
#   OUT             output path (default: studio/board.glb)
#   COPPER          pads (default, ~14 MB) | tracks (pads+tracks, ~41 MB)
#                   | full (pads+tracks+zones, ~46 MB) | none (~4 MB)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PCB="$ROOT/test-subject/source/omodri_laas.kicad_pcb"
M="${KICAD_3DMODELS:-/Applications/KiCad/KiCad.app/Contents/SharedSupport/3dmodels}"
P="${MODELS_3D:-$ROOT/test-subject/source/3D}"
OUT="${OUT:-$ROOT/studio/board.glb}"
case "${COPPER:-pads}" in
  pads) CU=(--include-pads) ;;
  tracks) CU=(--include-pads --include-tracks) ;;
  full) CU=(--include-pads --include-tracks --include-zones) ;;
  none) CU=() ;;
  *) echo "COPPER must be pads, tracks, full or none" >&2; exit 1 ;;
esac

command -v kicad-cli >/dev/null || { echo "kicad-cli not on PATH" >&2; exit 1; }
[ -d "$M" ] || { echo "KiCad 3D models not found at $M (set KICAD_3DMODELS)" >&2; exit 1; }
[ -d "$P" ] || echo "note: no custom models at $P; those parts export without a 3D body" >&2

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
sed -e "s#\${KICAD8_3DMODEL_DIR}#$M#g" \
    -e "s#\${KIPRJMOD}/3D#$P#g" \
    -e 's#\.wrl"#.step"#g' \
    "$PCB" > "$TMP/board.kicad_pcb"

kicad-cli pcb export glb -f ${CU[@]+"${CU[@]}"} --include-silkscreen --include-soldermask -o "$OUT" "$TMP/board.kicad_pcb"
ls -lh "$OUT"
