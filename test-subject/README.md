# Test subject: ODRI uDriver v3 (uOmodri)

## Source

- Repository: https://github.com/open-dynamic-robot-initiative/open-motor-driver-initiative
- Path: `hardware/udriver3`
- Commit: `7c935402ec492b8c63faf8e48f80b26c8638fe5e`
- License: BSD-3-Clause (see `LICENSE`)

## Board

- 8 copper layers: F.Cu, In1-In6, B.Cu
- 265 footprints, 389 nets
- TI TMS320F2838x triple-core C2000 MCU (EtherCAT, FSI, CAN-FD)
- KiCad 8 project (`version 20240108`), hierarchical schematic

## Contents

- `gerber/` — complete fabrication set: copper, mask, paste and silkscreen Gerbers,
  Edge.Cuts, PTH/NPTH drill files, position CSV, job file, and `omodri_laas.zip`.
- `source/` — KiCad PCB (`omodri_laas.kicad_pcb`), project file, root and
  hierarchical schematics, symbol and footprint libraries, BOM spreadsheets,
  netlist and XML export.
- `source/3D/` — the 24 STEP models the PCB references (see below).

Excluded to keep the fixture small: the schematic PDFs and the upstream 3D STEP
models the board does not use (the full `hardware/udriver3/3D` is about 27 MB).

## 3D models

The PCB references 24 project-local models as `${KIPRJMOD}/3D/<file>` (case
matters). Those files (~12.8 MB) are committed in `source/3D/`, copied unchanged
from upstream `hardware/udriver3/3D` at the pinned commit. `.gitattributes` marks
them `-text` so line endings stay byte-exact.

`fetch-3d-models.sh` re-checks each file against its git blob SHA-1 from the
upstream tree and re-downloads any that are missing or differ. It fails if the PCB
references a model the script does not list.

```bash
test-subject/fetch-3d-models.sh            # -> test-subject/source/3D/
test-subject/fetch-3d-models.sh /some/dir  # other destination
```

License: the upstream repo has a single root `LICENSE` (BSD-3-Clause, same as
`LICENSE` here) and no separate notice for `3D/`. The files are vendor models
(TI, Samtec, Hirose, Molex, Bosch, ...) redistributed by upstream under that
license; their original vendor terms may differ.

### GLB export check (KiCad 10.0.8)

The board points to KiCad 8 `.wrl` stock models; KiCad 10 ships `.step` only, so
export from a rewritten copy. `KIPRJMOD` is the board file's directory, so
rewrite `${KIPRJMOD}/3D` to the absolute path as well:

```bash
M=/Applications/KiCad/KiCad.app/Contents/SharedSupport/3dmodels
D=$PWD/test-subject/source/3D
sed -e "s#\${KICAD8_3DMODEL_DIR}#$M#g" -e 's#\.wrl"#.step"#g' -e "s#\${KIPRJMOD}/3D#$D#g" \
  test-subject/source/omodri_laas.kicad_pcb > /tmp/board.kicad_pcb
kicad-cli pcb export glb -f -o /tmp/b.glb /tmp/board.kicad_pcb 2>&1 | grep -c 'Could not add 3D model for'
```

Result: 55 missing without the `${KIPRJMOD}/3D` rewrite, 6 with it. The 6 left use stock
footprints for which KiCad never shipped a model (absent from
`kicad-packages3D` 8.0.0 and master), and upstream has no replacement:

| Refs | Model path in the PCB |
|---|---|
| D5, D7, D8 | `Diode_SMD.3dshapes/D_0201_0603Metric` |
| D11, D12 | `Diode_SMD.3dshapes/D_0402_1005Metric` |
| Q1 | `Package_DFN_QFN.3dshapes/Diodes_DFN1006-3` |
