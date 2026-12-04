// Builds the fixtures of the demo deployment (NEXT_PUBLIC_DEMO=1, see lib/demo.ts) into public/demo/.
//
//   npx tsx --tsconfig tsconfig.json --conditions react-server scripts/demo-fixtures.ts <exports dir>
//
// The board is test-subject/source (the ODRI uDriver v3) with the part numbers of R4 and C1 removed,
// so the schematic page shows two open parts. Everything else comes from the production backends,
// exported once into <exports dir>:
//   runs/<run id>.json   GET /route/web/run?id= of the sourcing backend ({run, doc}), for the uDriver
//                        run and the runs the three part chat candidates were offered in
//   account.json         a signed-in account's /api/account, /api/account/credits, /api/runs,
//                        /api/orders, /api/fx, /api/components and stored /api/part-risk answers
// Personal fields (email, address, phone, owner ids) are dropped here.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { componentRows, runUploads, type ReadRun } from "@/lib/components";
import { linesOf, partsOf, projectOf, runLines, zipProject, type ProjectFile } from "@/lib/kicad/project";
import { candidatesOf, specSearch } from "@/lib/kicad/search";
import { pickKey } from "@/lib/kicad/uploadState";
import { DEMO_BOARD_RUN, DEMO_SEARCH_RUN, DEMO_UPLOAD } from "@/lib/demo";
import { partTerm } from "@/lib/sourcer/doc";
import type { RunDoc } from "@/lib/sourcer/doc";

const [exportsDir] = process.argv.slice(2);
if (!exportsDir) throw new Error("usage: demo-fixtures.ts <exports dir>");
const SRC = "../test-subject/source";
const OUT = "public/demo";
mkdirSync(join(OUT, "runs"), { recursive: true });

type Doc = RunDoc & { lines: (RunDoc["lines"][number] & Record<string, unknown>)[] };
const readRun = (id: string) => JSON.parse(readFileSync(join(exportsDir, "runs", `${id}.json`), "utf8")) as { run: Record<string, unknown>; doc: Doc };
const account = JSON.parse(readFileSync(join(exportsDir, "account.json"), "utf8"));

// ---- the board: R4 (10k pull-up) and C1 (220nF) lose their part numbers -----------------

const OPEN = ["R4", "C1"];
const PN_FIELDS = /^\s*\(property "(Part No|DigiKey|Farnell|Mouser|RS|LCSC|MPN|Manufacturer_Part_Number)" "[^"]*"/;

function openParts(text: string, refs: string[]): string {
  const lines = text.split("\n");
  let inSymbol = -1;
  let ref = "";
  for (let i = 0; i < lines.length; i++) {
    if (/^\t\(symbol$/.test(lines[i]) || /^\t\(symbol\s/.test(lines[i])) {
      inSymbol = i;
      ref = "";
    }
    const r = /^\s*\(property "Reference" "([^"]+)"/.exec(lines[i]);
    if (r && inSymbol >= 0) {
      ref = r[1];
      if (refs.includes(ref)) {
        // The properties follow the reference: blank their part numbers up to the symbol's end.
        for (let j = i + 1; j < lines.length && !/^\t\)$/.test(lines[j]); j++) {
          if (PN_FIELDS.test(lines[j])) lines[j] = lines[j].replace(/ "[^"]*"$/, ' ""');
        }
      }
    }
  }
  return lines.join("\n");
}

const files: ProjectFile[] = readdirSync(SRC)
  .filter((f) => /\.kicad_(sch|pro)$/.test(f))
  .map((name) => {
    const text = readFileSync(join(SRC, name), "utf8");
    return { name, text: name === "omodri_laas.kicad_sch" ? openParts(text, OPEN) : text };
  });
writeFileSync(join(OUT, "project.zip"), zipProject(files, false));

const project = projectOf(files);
const parts = partsOf(project);
for (const ref of OPEN) if (!parts.some((p) => p.ref === ref && !p.chosen)) throw new Error(`${ref} is still chosen`);
const r4 = parts.find((p) => p.ref === "R4")!;
const r4Key = pickKey(r4.sheet.file, r4.symbol.uuid);

// ---- the part chat of R4 and its search run --------------------------------------------

const spec = {
  summary: "10k 0201 1% thick film chip resistor 1/20 W",
  category: "Resistor",
  package: "0201 (0603 metric)",
  must: ["10 kΩ", "1 % tolerance", "0201 / 0603 metric footprint", "at least 1/20 W"],
  nice: ["Panasonic ERJ-1G series, like the other 23 10k resistors on this board", "in stock at a franchised distributor"],
  queries: ["10k 0201 1% thick film resistor", "ERJ-1GNF1002C", "10kohm 0201 1% 1/20W"],
  assumptions: ["A pull-up from VDD_1V2 dissipates well under 1 mW, so 1/20 W is plenty"],
};

// The three 10k 0201 parts the sourcing backend found offers for, from the runs they were offered in.
const CANDIDATES: [run: string, mpn: string][] = [
  ["72f3cc45-e2a3-4252-ab1a-895b57663699", "ERJ1GNF1002C"],
  ["547346b1-36fd-488a-bc90-59a0414945e3", "CRCW020110K0FNED"],
  ["ca844cd9-6944-4f8f-b6db-b4f73f54550c", "RMCF0201FT10K0"],
];
const offers = CANDIDATES.flatMap(([run, mpn]) => {
  const all = readRun(run).doc.lines.flatMap((l) => l.offers ?? []);
  const found = all.filter((o) => (o.offered_mpn ?? "").toUpperCase() === mpn);
  if (!found.length) throw new Error(`no offer for ${mpn} in ${run}`);
  return [found[0]];
});

const search = specSearch(spec);
const boardDoc = readRun(DEMO_BOARD_RUN).doc;
const searchLine = {
  ...boardDoc.lines.find((l) => l.mpn.startsWith("ERJ-1GNF1002C"))!,
  line_id: 1,
  mpn: search.term,
  qty_per_board: 1,
  need_qty: 1,
  description: "spec:" + JSON.stringify({ queries: search.queries, words: search.words }),
  offers,
  alternatives: [],
  alt_search: null,
};
const searchDoc: RunDoc = {
  ...boardDoc,
  run: { ...boardDoc.run, run_id: DEMO_SEARCH_RUN, bom_name: "Part search: R4", queries_ok: 5, cost_usd: 0.5, shards: [] } as RunDoc["run"],
  lines: [searchLine as RunDoc["lines"][number]],
};
writeFileSync(join(OUT, "runs", `${DEMO_SEARCH_RUN}.json`), JSON.stringify(searchDoc));
const candidates = candidatesOf(offers, 1);
if (candidates.length !== 3) console.warn(`only ${candidates.length} candidates`);

const turn = (o: unknown) => ({ role: "assistant" as const, content: JSON.stringify(o) });
const questions = [
  { id: "tol", text: "Which tolerance does R4 need?", options: ["1% (recommended)", "5%", "0.1%"] },
  { id: "power", text: "Which power rating?", options: ["1/20 W, the 0201 standard (recommended)", "1/10 W or more"] },
  { id: "grade", text: "Does the board need automotive grade (AEC-Q200)?", options: ["No (recommended)", "Yes"] },
];
const answers = ["1%", "1/20 W, the 0201 standard", "No"];
const chat = [
  turn({
    say:
      "R4 is a 10k resistor in 0201 on the main sheet. It ties VDD_1V2 to the solder jumper JP1, next to R1 to R3 on the same rail: a pull-up for a configuration strap. Three things decide the part.",
    questions,
    spec: null,
    pick: "",
  }),
  { role: "user" as const, content: questions.map((q, i) => `${q.text} → ${answers[i]}`).join("\n") },
  turn({ say: "Thanks. That is a standard 1% thick film part; I keep it in the series the board already uses for its other 10k resistors.", questions: [], spec, pick: "" }),
  {
    role: "user" as const,
    content:
      `Search results of run ${DEMO_SEARCH_RUN} (JSON): ${JSON.stringify(candidates)}` +
      "\nCompare them with the spec and the answers. Recommend the one that fits best: reply with \"say\" (why, one or two sentences, " +
      "and anything that does not match) and \"pick\" (its part number), no questions and no spec.",
  },
  turn({
    say: "ERJ1GNF1002C fits best: Panasonic's 10k 1% 1/20 W 0201 part, the same series as the board's other 23 10k resistors, in stock at LCSC. The other two match the spec but would add a second reel.",
    questions: [],
    spec: null,
    pick: "ERJ1GNF1002C",
  }),
];
const best = candidates.find((c) => c.mpn === "ERJ1GNF1002C") ?? candidates[0];
const pick = { mpn: best.mpn, seller: best.seller, supplierPn: best.supplierPn, runId: DEMO_SEARCH_RUN };

// ---- the board run after the pick: the uDriver run, with R4 as its own line ------------

const picked = projectOf(files, { [r4Key]: pick });
const chosen = runLines(linesOf(partsOf(picked)));
let nextId = Math.max(...boardDoc.lines.map((l) => l.line_id)) + 1;
const runDocLines = chosen.map((line) => {
  const term = partTerm(line).trim().toLowerCase();
  const found = boardDoc.lines.find((l) => l.mpn.toLowerCase() === term);
  if (found) return { ...found, qty_per_board: line.qty, need_qty: line.qty };
  // R4 with its pick: the search line's offer for the picked part.
  return {
    ...searchLine,
    line_id: nextId++,
    mpn: partTerm(line),
    description: line.category,
    kind: "mpn",
    qty_per_board: line.qty,
    need_qty: line.qty,
    offers: offers.filter((o) => o.offered_mpn === best.mpn),
  };
});
const missing = chosen.length - runDocLines.length;
if (missing) throw new Error(`${missing} lines without a run line`);
const runDoc: RunDoc = { ...boardDoc, lines: runDocLines as RunDoc["lines"] };
writeFileSync(join(OUT, "runs", `${DEMO_BOARD_RUN}.json`), JSON.stringify(runDoc));

// ---- the account: dashboard, credits and components -------------------------------------

const scrubRun = (r: Record<string, unknown>) => ({ ...r, owner_id: "" }) as unknown as Record<string, unknown> & { created_at: string; finished_at: string };
const boardRun = scrubRun({ ...readRun(DEMO_BOARD_RUN).run, n_lines: runDocLines.length });
const searchRun = scrubRun({ ...boardRun, run_id: DEMO_SEARCH_RUN, bom_name: "Part search: R4", n_lines: 1, cost_usd: 0.5, queries_ok: 5 });
const upload = { id: DEMO_UPLOAD, kind: "schematic", name: "omodri_laas" };
const uploads = runUploads([
  { ...upload, run_id: DEMO_BOARD_RUN },
  { ...upload, pick_run: DEMO_SEARCH_RUN, pick_mpn: pick.mpn },
]);
const read: ReadRun[] = [
  { run: boardRun as never, doc: runDoc, cached: [] },
  { run: searchRun as never, doc: searchDoc, cached: [] },
];
const own = [...componentRows(read, uploads, account.fx.eurPer).values()];
const theirs = (account.components.components as { key: string }[]).filter((c) => !own.some((o) => o.key === c.key));

const profile = account.account.profile;
const api = {
  upload: { ...upload, runId: null, fileName: "omodri_laas.zip", hasFile: true, fileSize: 0, createdAt: boardRun.created_at, updatedAt: boardRun.finished_at },
  r4: { key: r4Key, ref: "R4" },
  chat,
  search: { runId: DEMO_SEARCH_RUN, spec: { summary: spec.summary, category: spec.category, package: spec.package, queries: spec.queries }, startedAt: searchRun.created_at },
  pick,
  credits: account.credits,
  fx: account.fx,
  runs: { runs: [boardRun, searchRun, ...account.runs.runs.map(scrubRun)] },
  orders: account.orders,
  account: {
    ...account.account,
    customer: { name: account.account.customer.name, email: "" },
    // A placeholder address instead of the account's, so the workspace asks for none.
    profile: {
      ...Object.fromEntries(Object.keys(profile).map((k) => [k, ""])),
      company: "Sourcery",
      contact: "Demo",
      address1: "Musterstrasse 1",
      postalCode: "10115",
      city: "Berlin",
      country: "DE",
    },
    addresses: [],
  },
  components: { ...account.components, components: [...own, ...theirs], runs: account.components.runs + 2 },
  partRisk: Object.fromEntries(
    Object.values(account.risk as Record<string, { q: string; body: unknown }>).map((r) => [new URLSearchParams(r.q).get("val")!.toLowerCase(), r.body]),
  ),
};
writeFileSync(join(OUT, "api.json"), JSON.stringify(api));
console.log(`board: ${parts.length} parts, ${chosen.length} lines after the pick; ${candidates.length} candidates; ${api.components.components.length} components`);
