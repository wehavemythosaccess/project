// Renders the sample board's Gerbers to top/bottom SVGs for the 3D view.
// Run from web/:  node scripts/render-board.mjs
// Output is committed, because Vercel builds from web/ and cannot see test-subject/.
import { createReadStream, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const pcbStackup = createRequire(import.meta.url)("pcb-stackup");

const SRC = "../test-subject/gerber";
const OUT = "public/sample";
const PX_WIDTH = 2400;
// The placement file is relative to the board's drill/place origin (its top-left
// corner), the Gerbers are in absolute page coordinates. This is that origin in
// Gerber coordinates, in mm.
const PLACEMENT_ORIGIN = [100, -50];

const files = readdirSync(SRC).filter((name) => /\.(g[a-z0-9]{1,2}|drl)$/i.test(name));
const layers = files.map((filename) => ({ filename, gerber: createReadStream(join(SRC, filename)) }));

const stackup = await pcbStackup(layers, {
  useOutline: true,
  color: {
    fr4: "#071416",
    cu: "#8fb4ae",
    cf: "#e8efed",
    sm: "rgba(3, 38, 42, 0.86)",
    ss: "#ffffff",
    sp: "#9aa5a3",
    out: "#3fb8ad",
  },
});

for (const side of ["top", "bottom"]) {
  const { svg, viewBox, width, height, units } = stackup[side];
  const px = `width="${PX_WIDTH}" height="${Math.round((PX_WIDTH * height) / width)}"`;
  writeFileSync(join(OUT, `board-${side}.svg`), svg.replace(/width="[^"]*" height="[^"]*"/, px));
  if (side === "top") {
    // viewBox is in 1/1000 of the Gerber unit, in Gerber coordinates (y up).
    const [x, y, w, h] = viewBox.map((v) => v / 1000);
    // Stored in placement-file coordinates, so parts and artwork line up.
    const board = { x: x - PLACEMENT_ORIGIN[0], y: y - PLACEMENT_ORIGIN[1], width: w, height: h };
    writeFileSync(join(OUT, "board.json"), JSON.stringify(board) + "\n");
    console.log(units, board);
  }
}
