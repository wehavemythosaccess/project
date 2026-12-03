# PCB Studio

A three.js viewer for the KiCad GLB export of the ODRI uDriver v3 (`test-subject/source/omodri_laas.kicad_pcb`).
It's plain HTML and JS with no build step. three.js 0.170.0 loads from jsDelivr through an import map.

## Run

```bash
studio/export-glb.sh                    # writes studio/board.glb (~14 MB, gitignored)
python3 -m http.server -d studio 8000   # open http://localhost:8000
```

You can also open another export with `?glb=<url>`, or drop a `.glb` file onto the viewport.

## Export options (`export-glb.sh`)

The board points at KiCad 8 `.wrl` models, but KiCad 10 only ships `.step`. Neither `-D` nor `--subst-models` fixes that, so the script exports from a temp copy with the paths rewritten.

| env | default | |
|---|---|---|
| `COPPER` | `pads` | `pads` ~14 MB · `tracks` ~41 MB · `full` (+zones) ~46 MB · `none` ~4 MB |
| `MODELS_3D` | `test-subject/source/3D` | where `${KIPRJMOD}/3D/*.stp` resolve. If it's missing, those 55 parts have no 3D body |
| `KICAD_3DMODELS` | macOS KiCad.app | stock KiCad 3D model dir |
| `OUT` | `studio/board.glb` | output path |

## Features

- Orbit, room environment, fit-to-board (`F` or the Fit button, double-click on empty space).
- Component list from the GLB node names, grouped by prefix (C, R, U, …). The filter does substring matching or globs (`R2*`).
- Select by clicking a part in the scene or in the list. The selection gets an outline and its name, position and size. Hovering shows a label.
- Show/hide per part (●) and per group, isolate (`I`), show all, and toggles for the body, copper, mask and silk layers.
- A TransformControls gizmo for the selection: `W` move, `E` rotate, `R` scale. There are also colour and opacity controls, plus reset for one part or for everything.
- Focus effect: dims the other parts (adjustable), with optional depth of field (BokehPass) focused on the selection.

## Notes on the GLB

- Each footprint is a node named by its reference designator. Board layers are unnamed `=>[0:1:1:N]` nodes under the root. The studio tells them apart by their KiCad default colours.
- KiCad writes sRGB colours into glTF's linear colour slot, so the studio converts the layer colours back. Without that, the board looks washed out.
- Layer nodes hold thousands of primitives. They're merged per material on load to keep the draw-call count low.
- `window.studio` exposes the scene state for debugging.
