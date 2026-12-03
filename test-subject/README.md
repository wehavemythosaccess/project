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

Excluded to keep the fixture small: 3D STEP models (`hardware/udriver3/3D`,
about 27 MB) and the schematic PDFs.
