# PCB Studio

A three.js viewer for the KiCad GLB export of the ODRI uDriver v3 (`test-subject/source/omodri_laas.kicad_pcb`).
It's plain HTML and JS with no build step. three.js 0.170.0 loads from jsDelivr through an import map.

## Run

```bash
studio/export-glb.sh                    # writes studio/board.glb (~14 MB, gitignored)
python3 -m http.server -d studio 8000   # open http://localhost:8000
```

You can also open another export with `?glb=<url>`, or drop a `.glb` file onto the viewport. To embed it in a website (`?embed` plus postMessage) and call the export API from a frontend, see [API.md](API.md).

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

## Export server (`server/`)

`kicad-cli` as an HTTP service, so a new board doesn't need a local KiCad. It runs on the `kicad/kicad:10.0.8-full` image, which ships the stock 3D models.

```bash
docker build --platform linux/amd64 -t pcb-export studio/server
docker run -p 8077:8000 pcb-export
curl -X POST 'localhost:8077/export?copper=pads' --data-binary @board.kicad_pcb -o board.glb
# or a zip of the project folder, so ${KIPRJMOD}/3D models resolve:
(cd test-subject/source && zip -r /tmp/p.zip omodri_laas.kicad_pcb 3D)
curl -X POST 'localhost:8077/export' --data-binary @/tmp/p.zip -o board.glb
```

Exporting the uDriver takes about 8 s. Results are cached by content hash under `/data/glb-cache` when that directory is writable.

Deployed as Verda serverless container `pcb-export` (CPU Node, 8 cores, 1–2 replicas, one always warm) at `https://containers.datacrunch.io/pcb-export/`. It needs `Authorization: Bearer <Verda inference API key>`. It runs the image built from `studio/server/Dockerfile`, pushed to `vccr.io/<project>/pcb-export:<commit>` and pulled with the Verda registry credential `t3code`. The URL and key go in `studio/server/.env` (gitignored): `VERDA_PCB_EXPORT_URL`, `VERDA_INFERENCE_KEY`. The Verda gateway answers CORS preflights with 404, so browsers can't call it directly. They need a small proxy that adds the key.
