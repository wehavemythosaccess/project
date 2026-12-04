// One part of a run, in detail, and a risk analysis of it by an agent on Verda with web access.
//   GET  ?runId&runLineId[&val&pkg&category]    {facts, stored}: identity, every offer, replacements
//                                               (404 when the run is not the customer's) and the last
//                                               stored analysis
//   GET  ?val                                   {facts, stored} for an MPN looked up without a run: the
//                                               newest of the customer's runs with that part, else only
//                                               the MPN (no offers)
//   POST PartRiskRequest                        NDJSON stream of PartRiskEvent: "step" events while
//                                               the agent searches and reads, then "result" or "error"
//
// Signed-in customers only. Every analysis is paid inference and costs ANALYSIS_COST credits
// (lib/credits.ts), taken before the agent starts (402 when the balance is short) and given back
// when the analysis ends without a result. Without a sourcing backend nothing is charged.
// The server reads the line from the run itself when the customer owns it; without a run, from the
// newest of their runs that has the part; otherwise it only uses what the browser sent (no offers).
// Every analysis is stored by component key, with or without a run (lib/riskStore.ts).
//
// Env: VERDA_INFERENCE_API_KEY (or VERDA_INFERENCE_KEY), optional VERDA_INFERENCE_MODEL; web search
// through BRAVE_SEARCH_API_KEY, else KEENABLE_API_KEYS (at most 0.40 USD per analysis), else keyless.
// Without a Verda key POST answers 503.

import { getCustomer, unauthorized } from "@/lib/account";
import { ANALYSIS_COST, NO_CREDITS } from "@/lib/credits";
import { analyzePart, TOTAL_STEPS } from "@/lib/partRisk/agent";
import { factsFromRequest, factsFromRun } from "@/lib/partRisk/facts";
import { inferenceConfigured } from "@/lib/partRisk/inference";
import { componentKey, getRisk, saveRisk } from "@/lib/riskStore";
import type { LineFacts, PartRiskEvent, PartRiskRequest } from "@/lib/partRisk/types";
import { docLineFor } from "@/lib/sourcer/doc";
import { addCredits, backendConfigured, getRun, listRuns } from "@/lib/sourcer/server";

export const maxDuration = 300;

/** The line's facts from the customer's run, or null when the run is not theirs or has no such line. */
async function runFacts(userId: string, req: PartRiskRequest): Promise<LineFacts | null> {
  if (!req.runId) return null;
  const { run, doc } = await getRun(req.runId);
  if (run.owner_id !== userId || !doc) return null;
  const found =
    (typeof req.runLineId === "number" && doc.lines.find((l) => l.line_id === req.runLineId)) ||
    docLineFor(doc, { id: "", val: req.line.val, pkg: req.line.pkg ?? "", category: req.line.category ?? "", refs: [], qty: 0 });
  return found ? factsFromRun(found, req) : null;
}

/** Runs a lookup without a run reads, newest first, and how many at once (as lib/components.ts). */
const LOOKUP_RUNS = 40;
const LOOKUP_PARALLEL = 8;

/** Without a run: the part from the newest finished run of the customer that has it, by component key. */
async function lookupFacts(userId: string, req: PartRiskRequest): Promise<LineFacts | null> {
  const key = componentKey(undefined, req.line.val);
  const runs = (await listRuns(userId, 100)).filter((r) => r.status === "complete" || r.status === "partial").slice(0, LOOKUP_RUNS);
  for (let i = 0; i < runs.length; i += LOOKUP_PARALLEL) {
    const docs = await Promise.all(runs.slice(i, i + LOOKUP_PARALLEL).map((r) => getRun(r.run_id).catch(() => null)));
    for (const res of docs) {
      if (!res?.doc || res.run.owner_id !== userId) continue;
      const found = res.doc.lines.find((l) => componentKey(l.identity?.orderable_mpn, l.mpn) === key || componentKey(undefined, l.mpn) === key);
      if (found) return factsFromRun(found, req);
    }
  }
  return null;
}

function parseRequest(body: unknown): PartRiskRequest | null {
  const b = body as Partial<PartRiskRequest> | null;
  const val = typeof b?.line?.val === "string" ? b.line.val.trim().slice(0, 120) : "";
  if (!val) return null;
  return {
    runId: typeof b?.runId === "string" && b.runId ? b.runId.slice(0, 100) : undefined,
    runLineId: typeof b?.runLineId === "number" ? b.runLineId : undefined,
    line: {
      val,
      pkg: typeof b?.line?.pkg === "string" ? b.line.pkg.slice(0, 120) : undefined,
      category: typeof b?.line?.category === "string" ? b.line.category.slice(0, 80) : undefined,
      qty: typeof b?.line?.qty === "number" ? b.line.qty : undefined,
      refs: Array.isArray(b?.line?.refs) ? b.line.refs.filter((r): r is string => typeof r === "string").slice(0, 40) : undefined,
    },
    progress: b?.progress && typeof b.progress === "object" ? b.progress : undefined,
  };
}

export async function GET(request: Request) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  const q = new URL(request.url).searchParams;
  const lineId = Number(q.get("runLineId"));
  const req = parseRequest({
    runId: q.get("runId") ?? undefined,
    runLineId: q.get("runLineId") && Number.isFinite(lineId) ? lineId : undefined,
    line: { val: q.get("val") ?? "", pkg: q.get("pkg") ?? "", category: q.get("category") ?? "" },
  });
  if (!req) return Response.json({ error: "val is required." }, { status: 400 });
  try {
    const facts = req.runId ? await runFacts(customer.id, req) : ((await lookupFacts(customer.id, req).catch(() => null)) ?? factsFromRequest(req));
    if (!facts) return Response.json({ error: "No such line in a run on this account." }, { status: 404 });
    // The customer's last analysis of this part, from any run (lib/riskStore.ts).
    const stored = await getRisk(customer.id, componentKey(facts.orderableMpn, facts.part)).catch(() => null);
    return Response.json({ facts, stored });
  } catch {
    return Response.json({ error: "The sourcing backend could not be read." }, { status: 502 });
  }
}

export async function POST(request: Request) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  const req = parseRequest(await request.json().catch(() => null));
  if (!req) return Response.json({ error: "line.val is required." }, { status: 400 });
  if (!inferenceConfigured()) return Response.json({ error: "The risk analysis is not configured (no inference key)." }, { status: 503 });
  const facts =
    (await (req.runId ? runFacts(customer.id, req) : lookupFacts(customer.id, req)).catch(() => null)) ?? factsFromRequest(req);
  // The charge, once per analysis; the same id with `risk-refund:` gives it back.
  const chargeId = backendConfigured() ? crypto.randomUUID() : "";
  if (chargeId) {
    try {
      await addCredits(customer.id, -ANALYSIS_COST, `risk:${chargeId}`, "risk analysis");
    } catch (e) {
      const short = e instanceof Error && e.message.includes(NO_CREDITS);
      return Response.json(
        {
          error: short
            ? `A risk analysis costs ${ANALYSIS_COST} credits and this account has fewer. Buy credits on the Credits page.`
            : "The credits for the analysis could not be booked, so it did not start.",
        },
        { status: short ? 402 : 502 },
      );
    }
  }
  const refund = () =>
    chargeId
      ? addCredits(customer.id, ANALYSIS_COST, `risk-refund:${chargeId}`, "refund").then(
          () => undefined,
          (e) => console.error("part-risk refund", chargeId, e),
        )
      : Promise.resolve();
  const signal = request.signal;

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: PartRiskEvent) => {
        try {
          controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
        } catch {
          // The client went away; the agent stops at its next check of the signal.
        }
      };
      try {
        const result = await analyzePart(facts, (step, label) => send({ type: "step", step, of: TOTAL_STEPS, label }), signal);
        await saveRisk(customer.id, componentKey(facts.orderableMpn, facts.part), result, req.runId).catch((e) => console.error("part-risk save", e));
        send({ type: "result", result });
      } catch (e) {
        await refund(); // no result, no charge
        if (!signal.aborted) {
          console.error("part-risk", e);
          send({ type: "error", error: e instanceof Error ? e.message : "The analysis failed." });
        }
      } finally {
        try {
          controller.close();
        } catch {
          // Already closed.
        }
      }
    },
  });
  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" },
  });
}
