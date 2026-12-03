#!/usr/bin/env bash
# Fetch (or re-verify) the project-local STEP models that source/omodri_laas.kicad_pcb references
# as ${KIPRJMOD}/3D/<file>, at the pinned upstream commit, into source/3D/.
# The files are committed; this re-checks them and restores any missing or changed.
#
# Usage: test-subject/fetch-3d-models.sh [dest-dir]   (default: test-subject/source/3D)
#
# Only the 24 referenced files are downloaded (~12.8 MB), not the whole upstream
# 3D folder. Each file is checked against its git blob SHA-1 from the pinned tree.
set -euo pipefail

REPO=open-dynamic-robot-initiative/open-motor-driver-initiative
COMMIT=7c935402ec492b8c63faf8e48f80b26c8638fe5e
BASE="https://raw.githubusercontent.com/$REPO/$COMMIT/hardware/udriver3/3D"

HERE=$(cd "$(dirname "$0")" && pwd)
DEST=${1:-$HERE/source/3D}
PCB=$HERE/source/omodri_laas.kicad_pcb

# git blob SHA-1 and file name, from the tree of $COMMIT (case matters)
MANIFEST='
4c760061a83b503a32f7e9bd7ef4481f423d182a AMASS_MR30PW-FB.STEP
dbdde0965e1ac11692ff104cbcf0f46d538dfcd6 AMASS_XT30PW-M.STEP
51f00a6549045ca6d6b9ce6b8443692bd4b19dbd BOSCH_BMI088.STEP
5d0d883f91915ac5d251cb022dd42effc1125cb4 C5750X7S2A226M280KB.STEP
c5e0ff2f2a35b2fecc90392cf8fe3aa4400692e9 DRY0006A.stp
32f4aaf855b711198bd1509b1b7bcae335fd964b ECS-TXO-2016-33-250-TR.stp
f60b721ba2691addb9642045d5df206e727ca662 FBH1-8P-5034800800.stp
1f75a587d94b5bb0ea103bdd337e85018c655f43 FC4L32R050FER.stp
68fbf96ad330a71fffa7c4b5886e2e1dfe5f8e5a HIROSE_DF13-10P-1.25DSA.stp
0db4bd115234e1d766a1cbc5958449efd53ec65a HIROSE_DF13-2P-1.25H.stp
559a2a299a45b3426f7b103f1278c19a05c64e6a HIROSE_DF13-4P-1.25H.stp
4340e4237cd5e02de351d0636c301c0d63f65519 HIROSE_DF13-5P-1.25H.stp
972e287ba2ccf18ebfa0c0b62ac237856b4c3735 MOLEX_microUSB_B_1050170001.stp
47963dfe8af823d5f865249a6c5a60d152bd574e MPS_MPM3804.step
33cd6b81294c6daf05f69481169082ead7dfe599 NeoPixel_1515_SK6805.step
ba5e611d61ede8dceb2932e6f2bd2be5d4ba3bb7 PTPSM56_B3QFN.stp
5325583db24f7688253c5726befbe3c506b93205 SAMTEC_ADF6-10-03.5-L-4-2-A-TR.stp
d0a953009894c53f3ce869d38d61431de94e7987 SAMTEC_ADF6-10-07.5-L-4-2-A-TR.stp
d1de6241ae2b6dfb95ac25146f4bf0e987975262 SAMTEC_TMS-102-02-G-S-RA.stp
d05ecf2302edc4d9407182d6993cc237ec0448d0 TI_CSD88599Q5DC.stp
cd86f92711bdec4bd8a501af5b01c76d7d590d24 TI_THVD24x0DRB.stp
1c7c8c4e76358ea78ec224a1943e3b7114fdeee2 TI_TMS320F28388D.stp
6ca73ebdc9385662b5008e7adfe70418a159c653 TI_TS3USB221RSE.stp
b1cb3ae271439d0ee08f2912de2d42ee7a5c5804 USON-14_RVZ14.STEP
'

# Fail early if the board references a model this manifest does not cover.
# shellcheck disable=SC2016  # literal ${KIPRJMOD}, not an expansion
missing=$(grep -o '\${KIPRJMOD}/3D/[^"]*' "$PCB" | sed 's#.*/3D/##' | sort -u |
  while read -r f; do grep -q " $f\$" <<<"$MANIFEST" || echo "$f"; done)
if [ -n "$missing" ]; then
  echo "error: PCB references models not in the manifest:" >&2
  echo "$missing" >&2
  exit 1
fi

blob_sha() { git hash-object --no-filters "$1"; }

# Download into a fresh temp dir, verify, then move into place.
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$DEST"

n=0
while read -r sha f; do
  [ -n "$f" ] || continue
  if [ -f "$DEST/$f" ] && [ "$(blob_sha "$DEST/$f")" = "$sha" ]; then
    n=$((n + 1)); continue
  fi
  curl -fsSL --retry 3 -o "$TMP/$f" "$BASE/$f"
  got=$(blob_sha "$TMP/$f")
  if [ "$got" != "$sha" ]; then
    echo "error: $f: blob sha $got, expected $sha" >&2
    exit 1
  fi
  mv "$TMP/$f" "$DEST/$f"
  n=$((n + 1))
  echo "fetched $f"
done <<<"$MANIFEST"

echo "$n models verified in $DEST"
