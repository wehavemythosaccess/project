"use client";
// Example of the fit check on replacement cards, without sign-in or a sourcing run: the cards are
// the real component, and "Verify fit" replays the answers of two real checks (Boat sandbox, KiCad,
// model on Verda) of U1 on test-subject/source/omodri_laas.kicad_pcb instead of running new ones.
import { useEffect, useState } from "react";
import AlternativesRow from "@/components/Alternatives";
import { PageHead } from "@/components/dashboard/ui";
import type { Alternative, Offer } from "@/lib/types";
import "../../landing.css";
import "../../dashboard/order/order.css";

// Recorded on 4 December 2026, as POST /api/fit-check answers them.
const RESULTS: Record<string, unknown> = { SN74LVC2G17DRYR: {"verdict": "fits", "summary": "TI DRY SON-6 is the same 1.45x1.0mm 6-pin 0.5mm-pitch land pattern as the SOT886, and all six pins match the board nets.", "packageMatch": true, "pins": [{"pad": "1", "net": "/OMODRI_QuadEncod/ENC1_A", "original": "input (buffer A1) on SOT886", "replacement": "1A, input channel 1", "ok": true}, {"pad": "2", "net": "GND", "original": "ground on SOT886", "replacement": "GND, ground", "ok": true}, {"pad": "3", "net": "/OMODRI_QuadEncod/ENC1_B", "original": "input (buffer A2) on SOT886", "replacement": "2A, input channel 2", "ok": true}, {"pad": "4", "net": "/OMODRI_GPIO/ENC1_CHB", "original": "output (buffer Y2) on SOT886", "replacement": "2Y, output channel 2", "ok": true}, {"pad": "5", "net": "VDD_3V3", "original": "supply on SOT886", "replacement": "VCC, power", "ok": true}, {"pad": "6", "net": "/OMODRI_GPIO/ENC1_CHA", "original": "output (buffer Y1) on SOT886", "replacement": "1Y, output channel 1", "ok": true}], "issues": [], "drc": null, "ref": "U1", "footprint": "udriver3:SOT886_USON_6_1.45x1.0mm_P0.5mm", "sources": {"replacement": "https://www.ti.com/lit/ds/symlink/sn74lvc2g17.pdf"}, "seconds": 17.6}, SN74LVC1G17DRYR: {"verdict": "differs", "summary": "Same 6-pad 1.45x1.0mm SON footprint, but the replacement is a single buffer with a different pinout, so pads 1, 3, 5 and 6 conflict.", "packageMatch": true, "pins": [{"pad": "1", "net": "/OMODRI_QuadEncod/ENC1_A", "original": "input A of one buffer (74LVC2G17 dual buffer)", "replacement": "NC, not connected", "ok": false}, {"pad": "2", "net": "GND", "original": "ground", "replacement": "GND, ground", "ok": true}, {"pad": "3", "net": "/OMODRI_QuadEncod/ENC1_B", "original": "input A of second buffer", "replacement": "GND, ground", "ok": false}, {"pad": "4", "net": "/OMODRI_GPIO/ENC1_CHB", "original": "output Y of second buffer", "replacement": "Y, output", "ok": false}, {"pad": "5", "net": "VDD_3V3", "original": "VCC supply", "replacement": "NC, not connected", "ok": false}, {"pad": "6", "net": "/OMODRI_GPIO/ENC1_CHA", "original": "output Y of first buffer", "replacement": "VCC, power terminal", "ok": false}], "issues": ["Replacement is a single buffer; original is dual, so two signal channels are lost.", "Pad 1 (ENC1_A input) lands on NC in the replacement.", "Pad 3 (ENC1_B input) lands on GND in the replacement.", "Pad 5 (VDD_3V3) lands on NC in the replacement, so the part would be unpowered.", "Pad 6 (ENC1_CHA output) lands on VCC in the replacement.", "Pad 4 (ENC1_CHB output) lands on the single output Y, but its input pad 3 is grounded."], "drc": null, "ref": "U1", "footprint": "udriver3:SOT886_USON_6_1.45x1.0mm_P0.5mm", "sources": {"replacement": "https://www.ti.com/lit/ds/symlink/sn74lvc1g17.pdf"}, "seconds": 18.8} };
const offer = (unitPrice: number, supplier: string): Offer => ({ supplier, origin: "DE", carrier: "In stock", broker: false, unitPrice, buyQty: 1, needQty: 1, total: unitPrice, leadDays: 3 });
const ALTS: Alternative[] = [
  { mpn: "SN74LVC2G17DRYR", manufacturer: "Texas Instruments", dropIn: "drop_in_check", package: "SON-6 (DRY)", differences: "Same function, other maker", offer: offer(0.21, "Mouser"), urls: ["https://www.ti.com/lit/ds/symlink/sn74lvc2g17.pdf"] },
  { mpn: "SN74LVC1G17DRYR", manufacturer: "Texas Instruments", dropIn: "unverified", package: "SON-6 (DRY)", differences: "Listed as a related part", offer: offer(0.12, "DigiKey"), urls: ["https://www.ti.com/lit/ds/symlink/sn74lvc1g17.pdf"] },
];
// Stands in for the uploaded board; the recorded answers do not read it.
const BOARD = new Uint8Array([1]);

export default function FitPreview() {
  const [chosen, setChosen] = useState<string>();
  // Answers the component's request from the recordings, after a short wait in place of the 20 s a real check takes.
  useEffect(() => {
    const real = window.fetch;
    window.fetch = async (input, init) => {
      if (String(input).includes("/api/fit-check")) {
        const job = JSON.parse(String((init?.body as FormData).get("job")));
        await new Promise((r) => setTimeout(r, 2500));
        return new Response(JSON.stringify(RESULTS[job.replacement.mpn]), { headers: { "Content-Type": "application/json" } });
      }
      return real(input, init);
    };
    return () => void (window.fetch = real);
  }, []);
  return (
    <>
      <PageHead
        title="Fit check"
        note="Example with recorded results. On a real order, Verify fit starts a sandbox where KiCad reads your board and both datasheets are compared pin by pin."
      />
      <div className="pro order-demo">
        <div className="demo">
          <div className="demo-side">
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>Qty</th><th>Part</th><th>Refs</th><th>Supplier</th><th>Ships from</th><th className="num">Unit</th><th className="num">Total</th><th>Delivery</th></tr>
                </thead>
                <tbody>
                  <tr className="obsolete">
                    <td>10</td>
                    <td>74LVC2G17GM<span className="sub ident">Nexperia<span className="lc lc-obsolete">OBSOLETE</span></span><span className="sub">XSON6 (SOT886) · Dual Schmitt-trigger buffer</span></td>
                    <td className="dim">U1</td><td>–</td><td>–</td><td className="num">–</td><td className="num">–</td><td>–</td>
                  </tr>
                  <AlternativesRow
                    part="74LVC2G17GM" alternatives={ALTS} searching={false} colSpan={8} all={false}
                    chosen={chosen} canChoose onChoose={(a) => setChosen(a?.mpn)} onToggle={() => {}} onEnter={() => {}} onLeave={() => {}}
                    board={BOARD} refs={["U1"]} original={{ mpn: "74LVC2G17GM", manufacturer: "Nexperia", package: "XSON6 (SOT886)" }}
                  />
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
