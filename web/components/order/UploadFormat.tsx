"use client";

import { useRef, useState, type ReactNode } from "react";

/** Paste-ready instructions for a coding agent that has the PCB project checked out. */
export const ZIP_PROMPT = `Prepare a zip of this PCB project for upload to Sourcery (BOM sourcing).

Find the board in this repository (KiCad, Altium, EasyEDA, Eagle or exported fabrication files) and build ONE zip with:

1. The board, one of:
   a. The KiCad board file (*.kicad_pcb). Preferred: it carries placements and the outline. Add the .step/.stp/.wrl 3D models it references if they are in the repo.
   b. Otherwise a pick-and-place / placement CSV (KiCad: kicad-cli pcb export pos --format csv --units mm --side both). Header columns: Ref (or Designator), Val (or Value/Comment), Package (or Footprint), PosX (or Mid X), PosY (or Mid Y), Rot, Side (top/bottom). One file for both sides or one per side.

2. A BOM, strongly recommended: a CSV with "bom" in the file name (comma, semicolon or tab separated). Required columns: MPN (manufacturer part number, also accepted: "Manufacturer Part Number", "Mfr Part Number", "Part Number") or Value, plus Designator (e.g. "R1,R2,R5") or Qty. Optional: Manufacturer, Description, Footprint, DNP. One row per part, designators matching the board. Do NOT put X/Y position columns in the BOM. Mark parts that are not fitted with DNP. KiCad 8+: kicad-cli sch export bom --fields 'Reference,Value,Footprint,\${QUANTITY},MPN,Manufacturer,\${DNP}' --labels 'Designator,Value,Footprint,Qty,MPN,Manufacturer,DNP' --group-by 'Value,Footprint,MPN' -o bom.csv <project>.kicad_sch (use the schematic's real MPN field name).

3. Optional: Gerbers and drill files (.gbr/.gtl/.gbl/.gto/.gko/.drl ...) for the board artwork. Gerbers alone are not enough: they carry no part list.

Rules:
- Fill in missing MPNs only where you are certain (from schematic fields, datasheets or existing BOMs in the repo). Never invent part numbers; leave the cell empty and list those parts instead.
- No build output, no backups (*-bak, *.kicad_prl), no __MACOSX folders.
- Name it <project>-sourcery.zip at the repo root and do not commit it.

When done, report: the zip path, the files in it, the number of BOM lines, and every part still without an MPN.`;

/** Button that explains what the board upload accepts and offers a prompt to prep the zip with an agent. */
export default function UploadFormat({
  className = "btn-s upload-format-open",
  children = "Zip format",
}: {
  className?: string;
  children?: ReactNode;
} = {}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [copied, setCopied] = useState(false);

  const copy = () =>
    navigator.clipboard?.writeText(ZIP_PROMPT).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });

  return (
    <>
      <button type="button" className={className} onClick={() => ref.current?.showModal()}>
        {children}
      </button>
      <dialog
        ref={ref}
        className="upload-format"
        aria-labelledby="upload-format-title"
        onClick={(e) => e.target === ref.current && ref.current?.close()}
      >
        <header>
          <h2 id="upload-format-title">What to upload</h2>
          <button className="btn-s" onClick={() => ref.current?.close()} aria-label="Close">
            ✕
          </button>
        </header>

        <p>
          One file: a KiCad board (<code>.kicad_pcb</code>), a placement file (<code>*-pos.csv</code>) or a{" "}
          <code>.zip</code> with these:
        </p>
        <ul>
          <li>
            <b>Board (required).</b> The <code>.kicad_pcb</code>, plus its <code>.step</code>/<code>.wrl</code> models
            for the 3D view. Or a placement CSV with <code>Ref</code>, <code>Val</code>, <code>Package</code>,{" "}
            <code>PosX</code>, <code>PosY</code>, <code>Rot</code>, <code>Side</code> (JLC CPL and Altium
            pick-and-place headers work too).
          </li>
          <li>
            <b>BOM (recommended).</b> A CSV with <code>bom</code> in its name and an <code>MPN</code> (or{" "}
            <code>Value</code>) column plus <code>Designator</code> or <code>Qty</code>. Optional{" "}
            <code>Manufacturer</code>, <code>Description</code>, <code>DNP</code>. Without it we source from the
            footprint values.
          </li>
          <li>
            <b>Gerbers (optional).</b> Rendered as board artwork. Gerbers alone carry no part list.
          </li>
        </ul>

        <div className="upload-format-prompt">
          <div className="upload-format-prompt-head">
            <span>Let your coding agent build the zip</span>
            <button className="btn-s" onClick={copy}>
              {copied ? "Copied" : "Copy prompt"}
            </button>
          </div>
          <pre>{ZIP_PROMPT}</pre>
        </div>
      </dialog>
    </>
  );
}
