"""Risk worker: turns sourcing runs, open order lines and supplier numbers into risk findings
and the "Needs attention" queue of the dashboard, with a model on Verda managed inference.

Loop (`python -m sourcer risk`):
  1. every finished run without an analysis gets one queued (id `run:<run id>`);
  2. every queued row of `risk_analysis` is claimed, sent to the model and answered with
     `ingest_findings` or `fail_analysis`;
  3. the state of the integrations is reported for the System page.

The model only sees facts taken from the database or passed in by the caller, and a finding is
kept only if its `ref` is one of the refs in those facts. See CONTRACT.md, "Dashboard".
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import time

from .stdb import ReducerError, Stdb, _lit
from .verda import Verda, VerdaError

log = logging.getLogger("sourcer.risk")

SEVERITIES = ("high", "medium", "low")
CATEGORIES = ("no_source", "single_source", "broker_only", "thin_stock", "price", "lead_time", "lifecycle",
              "no_alternative", "data_quality", "late_delivery", "supplier_reliability",
              "supplier_concentration", "other")
SCOPE_CATEGORIES = {
    "run": CATEGORIES[:9] + ("other",),
    "orders": ("late_delivery", "supplier_reliability", "supplier_concentration", "price", "data_quality", "other"),
    "suppliers": ("supplier_reliability", "supplier_concentration", "lead_time", "price", "data_quality", "other"),
}
MAX_FINDINGS = 40           # asked of the model; the module accepts up to 60
MAX_OFFERS_PER_LINE = 8
MAX_ALTS_PER_LINE = 4
RUNS_QUEUED_PER_POLL = 3
STATUS_EVERY_S = 60
_ID_OK = re.compile(r"^[\w.:-]{1,160}$")


def run_analysis_id(run_id: str) -> str:
    """Analysis id the worker uses for a run. Run ids are free text, analysis ids are not."""
    aid = f"run:{run_id}"
    return aid if _ID_OK.match(aid) else "run:h" + hashlib.sha256(run_id.encode()).hexdigest()[:24]


# ---------------------------------------------------------------- facts

def _drop_empty(d: dict) -> dict:
    return {k: v for k, v in d.items() if v not in (None, "", [], {})}


def run_facts(doc: dict) -> tuple[dict, set[str]]:
    """Compact, model-readable facts of a run document and the refs a finding may name."""
    run = doc.get("run") or {}
    run_id = run.get("run_id", "")
    lines, refs = [], set()
    for line in doc.get("lines") or []:
        ref = f"{run_id}:{line.get('line_id')}"
        refs.add(ref)
        ident, verdict = line.get("identity") or {}, line.get("verdict") or {}
        offers = line.get("offers") or []
        by_class: dict[str, int] = {}
        for o in offers:
            by_class[o.get("seller_class") or "unknown"] = by_class.get(o.get("seller_class") or "unknown", 0) + 1
        # what buying the line's whole need from the seller costs (order_qty x unit price), not the unit price
        ranked = sorted(offers, key=lambda o: (o.get("seller_class") not in ("standard", "standard_via_aggregator"),
                                               o.get("ext_price") is None and o.get("unit_price_at_need") is None,
                                               o.get("ext_price") or o.get("unit_price_at_need") or 0))
        best = verdict.get("best") or {}
        progress = line.get("progress") or {}
        lines.append(_drop_empty({
            "ref": ref,
            "mpn": line.get("mpn"), "kind": line.get("kind"), "description": line.get("description"),
            "need_qty": line.get("need_qty"), "ref_price_usd": line.get("ref_price_usd"),
            "manufacturer": ident.get("manufacturer"), "function": ident.get("function"),
            "lifecycle": ident.get("lifecycle"),
            "verdict": _drop_empty({
                "verdict": verdict.get("verdict"), "total_standard_stock": verdict.get("total_standard_stock"),
                "best_seller": best.get("seller"), "best_unit_price_usd": best.get("unit_price_usd"),
                "price_ratio_to_ref": verdict.get("price_ratio"), "lead_weeks_min": verdict.get("lead_weeks_min"),
                "eta_standard_earliest": verdict.get("eta_standard_earliest"),
                "eta_overall_earliest": verdict.get("eta_overall_earliest"),
                "max_broker_stock": verdict.get("max_broker_stock"), "min_broker_usd": verdict.get("min_broker_usd"),
            }),
            "offers_by_seller_class": by_class,
            "offers": [_drop_empty({
                "seller": o.get("seller"), "seller_class": o.get("seller_class"), "offered_mpn": o.get("offered_mpn"),
                "stock": o.get("stock"), "moq": o.get("moq"), "order_multiple": o.get("order_multiple"),
                "order_qty": o.get("order_qty"), "unit_price_at_need": o.get("unit_price_at_need"),
                "ext_price": o.get("ext_price"),
                "currency": o.get("currency"), "eta_earliest": (o.get("delivery") or {}).get("eta_earliest"),
                "eta_basis": (o.get("delivery") or {}).get("basis"),
                "ships_from": (o.get("delivery") or {}).get("ships_from"),
                "check": (o.get("check") or {}).get("status"), "flags": o.get("flags"),
                "url": (o.get("links") or {}).get("source_url"),
            }) for o in ranked[:MAX_OFFERS_PER_LINE]],
            "alternatives_total": len(line.get("alternatives") or []),
            "alternatives": [_drop_empty({
                "mpn": a.get("mpn"), "drop_in": a.get("drop_in"), "orderable": a.get("orderable"),
                "verdict": (a.get("verdict") or {}).get("verdict"), "differences": a.get("differences"),
            }) for a in (line.get("alternatives") or [])[:MAX_ALTS_PER_LINE]],
            "stages_not_done": sorted(s for s, state in progress.items() if state != "done"),
        }))
    facts = {
        "bom": run.get("bom_name"), "run_status": run.get("status"), "boards_to_build": run.get("build_qty"),
        "deliver_to": run.get("destination"), "lines": lines,
    }
    return facts, refs


def caller_facts(scope: str, input_json: str) -> tuple[dict, set[str]]:
    """Facts passed in by the dashboard for scope orders / suppliers, and the refs they contain."""
    data = json.loads(input_json)
    refs: set[str] = set()
    if scope == "orders":
        for line in data.get("lines") or []:
            if isinstance(line, dict) and line.get("ref"):
                refs.add(str(line["ref"]))
        for sup in data.get("suppliers") or []:         # optional supplier context for the lines
            if isinstance(sup, dict) and sup.get("supplier"):
                refs.add(str(sup["supplier"]))
    else:
        for sup in data.get("suppliers") or []:
            if isinstance(sup, dict) and sup.get("supplier"):
                refs.add(str(sup["supplier"]))
    if not refs:
        key = "lines[].ref" if scope == "orders" else "suppliers[].supplier"
        raise ValueError(f"input has no {key}")
    return data, refs


# ---------------------------------------------------------------- prompt

_SCOPE_BRIEF = {
    "run": (
        "The facts are one sourcing run: every line of a PCB bill of materials with the offers found for it. "
        "Seller classes: standard (franchised distributor), standard_via_aggregator, broker, marketplace, unknown. "
        "Line verdicts: OK means standard sellers cover the need; anything else is a problem by itself. "
        "Judge, per line, whether the board can be built on time and at a sane price: nothing orderable, a single "
        "standard seller, brokers only, stock that barely covers need_qty, a price far above ref_price_usd, an "
        "order_qty (MOQ, reel or order multiple) far above need_qty that makes ext_price high, long or "
        "unknown lead time, a lifecycle other than ACTIVE, and a risky line without an orderable drop-in alternative. "
        "A line whose stages are not done has incomplete facts: say so (data_quality) instead of guessing. "
        "ref is the line's ref. title is the mpn. Put the offer URLs the finding rests on into evidence."
    ),
    "orders": (
        "The facts are open customer order lines with their promised and tracked delivery. delay_days is how many "
        "days after the promise tracking expects the line; a rescue reorders a line by express at rescue_cost_eur, "
        "paid by us. Judge which lines endanger a customer's build and whether to rescue now, wait, or tell the "
        "customer. Weigh the delay, the value of the line, the rescue cost and whether other lines of the same order "
        "are late too (one late line blocks the whole board). ref is the line's ref; for a finding about a supplier "
        "as a whole use the supplier name as ref if it is listed under suppliers. title is the part (or supplier). "
        "Put the facts you used into evidence as short strings, e.g. \"delay_days=6\"."
    ),
    "suppliers": (
        "The facts are per-supplier delivery numbers over recent orders: on_time is the share of lines that kept "
        "their promised date (0..1), settings.on_time_target is the share we expect in percent, suppliers with fewer "
        "lines than settings.min_lines are too small to judge (data_quality at most). Judge which suppliers are a "
        "risk to keep routing orders to, where volume is too concentrated, and what to ask of each supplier. "
        "ref and title are the supplier name. Put the numbers you used into evidence as short strings."
    ),
}


def build_messages(scope: str, facts: dict) -> list[dict]:
    system = (
        "You are the risk analyst of a hardware procurement service that sources and orders the parts of customers' "
        "PCBs. You write the risk register that the operations team works from.\n\n"
        + _SCOPE_BRIEF[scope] + "\n\n"
        "Rules:\n"
        "- Use only the facts in the user message. Never invent a seller, price, stock, date or part. If a fact is "
        "missing, say that it is missing.\n"
        "- One finding per risk. No finding for things that are fine. At most " + str(MAX_FINDINGS) + " findings, "
        "the most serious first; if there are more, keep the worst.\n"
        "- severity: high = blocks a build or loses money unless someone acts now; medium = likely to hurt, act this "
        "week; low = worth knowing. score: 0..100, consistent with severity (high 70..100, medium 40..69, low 0..39).\n"
        "- needs_attention: true only if a person should act on it today. Keep this list short.\n"
        "- headline: at most 12 words, concrete, with the number that matters. detail: two or three sentences with "
        "the facts behind it. action: one imperative sentence a buyer can carry out.\n"
        "- category is one of: " + ", ".join(SCOPE_CATEGORIES[scope]) + ".\n"
        "- Plain English, no markdown.\n\n"
        "Answer with one JSON object and nothing else:\n"
        '{"summary": "<two sentences on the overall picture>", "findings": [{"ref": "", "title": "", '
        '"category": "", "severity": "high|medium|low", "score": 0, "headline": "", "detail": "", "action": "", '
        '"needs_attention": false, "evidence": [""]}]}'
    )
    return [{"role": "system", "content": system},
            {"role": "user", "content": json.dumps(facts, separators=(",", ":"), ensure_ascii=False)}]


# ---------------------------------------------------------------- answer

class AnswerError(Exception):
    """The model's answer cannot be used."""


def _json_object(text: str) -> dict:
    text = text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```[a-zA-Z]*\s*|\s*```$", "", text)
    try:
        value = json.loads(text)
    except ValueError:
        start, end = text.find("{"), text.rfind("}")
        if start < 0 or end <= start:
            raise AnswerError("the answer holds no JSON object") from None
        try:
            value = json.loads(text[start:end + 1])
        except ValueError as e:
            raise AnswerError(f"the answer is not valid JSON: {e}") from None
    if not isinstance(value, dict):
        raise AnswerError("the answer is not a JSON object")
    return value


def parse_answer(scope: str, text: str, refs: set[str]) -> tuple[str, list[dict], int]:
    """(summary, findings as reducer rows, number of findings dropped). A finding is dropped when
    its ref is not among the facts or it has no headline; other fields are repaired."""
    value = _json_object(text)
    raw = value.get("findings")
    if not isinstance(raw, list):
        raise AnswerError('the answer has no "findings" list')
    allowed = SCOPE_CATEGORIES[scope]
    out, dropped = [], 0
    for f in raw:
        if not isinstance(f, dict):
            dropped += 1
            continue
        ref, headline = str(f.get("ref") or "").strip(), str(f.get("headline") or "").strip()
        if ref not in refs or not headline:
            dropped += 1
            continue
        severity = str(f.get("severity") or "").strip().lower()
        try:
            score = int(round(float(f.get("score"))))
        except (TypeError, ValueError):
            score = {"high": 80, "medium": 50, "low": 20}.get(severity, 20)
        score = max(0, min(100, score))
        if severity not in SEVERITIES:
            severity = "high" if score >= 70 else "medium" if score >= 40 else "low"
        category = str(f.get("category") or "").strip().lower()
        evidence = f.get("evidence") if isinstance(f.get("evidence"), list) else []
        out.append({
            "ref": ref, "title": str(f.get("title") or ref).strip(),
            "category": category if category in allowed else "other",
            "severity": severity, "score": score, "headline": headline,
            "detail": str(f.get("detail") or "").strip(), "action": str(f.get("action") or "").strip(),
            "needs_attention": f.get("needs_attention") is True,
            "evidence": [str(e) for e in evidence if isinstance(e, (str, int, float)) and str(e).strip()][:8],
        })
    out.sort(key=lambda f: -f["score"])
    dropped += max(0, len(out) - 60)
    return str(value.get("summary") or "").strip(), out[:60], dropped


# ---------------------------------------------------------------- worker

class RiskWorker:
    def __init__(self, stdb: Stdb, verda: Verda, poll_interval: float = 5.0, reasoning_effort: str | None = None,
                 max_tokens: int = 32000, auto_runs: bool = True):
        self.stdb, self.verda = stdb, verda
        self.poll_interval, self.reasoning_effort, self.max_tokens = poll_interval, reasoning_effort, max_tokens
        self.auto_runs = auto_runs
        self._status_at = 0.0
        self._inference = ("off", "not called yet")

    # -- queue
    def queue_finished_runs(self) -> None:
        known = {r["id"] for r in self.stdb.sql("SELECT id FROM risk_analysis WHERE scope = 'run'")}
        runs = []
        for status in ("complete", "partial"):
            runs += self.stdb.sql(f"SELECT run_id, finished_at FROM run WHERE status = {_lit(status)}")
        runs.sort(key=lambda r: r.get("finished_at") or 0, reverse=True)
        queued = 0
        for r in runs:
            aid = run_analysis_id(r["run_id"])
            if aid in known:
                continue
            try:
                self.stdb.call("request_risk_analysis", {"id": aid, "scope": "run", "subject": r["run_id"], "input_json": ""})
            except ReducerError as e:
                if e.status != 530:
                    raise
                log.info("could not queue an analysis for run %s: %s", r["run_id"], e.message[:200])
                return
            queued += 1
            if queued >= RUNS_QUEUED_PER_POLL:
                return

    def queued(self) -> list[dict]:
        rows = self.stdb.sql("SELECT * FROM risk_analysis WHERE status = 'queued'")
        return sorted(rows, key=lambda r: r.get("requested_at") or 0)

    # -- one analysis
    def facts(self, a: dict) -> tuple[dict, set[str]]:
        if a["scope"] != "run":
            return caller_facts(a["scope"], a["input_json"])
        rows = self.stdb.sql(f"SELECT json FROM run_doc WHERE run_id = {_lit(a['subject'])}")
        if not rows:
            raise ValueError(f"run {a['subject']} has no document yet")
        facts, refs = run_facts(json.loads(rows[0]["json"]))
        if not refs:
            raise ValueError(f"run {a['subject']} has no lines")
        return facts, refs

    def analyse(self, a: dict) -> None:
        aid = a["id"]
        try:
            model = self.verda.pick_model()
            self.stdb.call("claim_analysis", {"id": aid, "model": model})
        except ReducerError as e:
            if e.status == 530:
                log.info("analysis %s not claimed: %s", aid, e.message[:200])
                return
            raise
        except VerdaError as e:
            self._inference = ("error", str(e)[:200])
            log.error("no model for analysis %s: %s", aid, e)
            return                                    # stays queued until inference works
        started = time.monotonic()
        try:
            facts, refs = self.facts(a)
            reply = self.verda.chat(build_messages(a["scope"], facts), max_tokens=self.max_tokens,
                                    reasoning_effort=self.reasoning_effort)
            self._inference = ("on", f"{reply.model} answered")
            if not reply.content.strip():
                raise AnswerError(f"empty answer (finish_reason {reply.finish_reason}): raise RISK_MAX_TOKENS "
                                  "or lower VERDA_REASONING_EFFORT")
            summary, findings, dropped = parse_answer(a["scope"], reply.content, refs)
            self.stdb.call("ingest_findings", {"id": aid, "summary": summary, "findings": findings,
                                               "input_tokens": reply.input_tokens, "output_tokens": reply.output_tokens})
            log.info("analysis %s (%s): %d findings, %d dropped, %d in / %d out tokens, %.0f s", aid, a["scope"],
                     len(findings), dropped, reply.input_tokens, reply.output_tokens, time.monotonic() - started)
        except VerdaError as e:
            self._inference = ("error", str(e)[:200])
            self._fail(aid, f"inference: {e}")
        except (AnswerError, ValueError, KeyError) as e:
            self._fail(aid, str(e))

    def _fail(self, aid: str, error: str) -> None:
        log.error("analysis %s failed: %s", aid, error)
        try:
            self.stdb.call("fail_analysis", {"id": aid, "error": error[:400]})
        except ReducerError as e:
            log.error("could not record the failure of %s: %s", aid, e)

    # -- status
    def report_status(self, force: bool = False) -> None:
        if not force and time.monotonic() - self._status_at < STATUS_EVERY_S:
            return
        self._status_at = time.monotonic()
        keenable = bool((os.environ.get("KEENABLE_API_KEYS") or os.environ.get("KEENABLE_KEYS_FILE") or "").strip())
        rows = [
            ("inference", self._inference[0], f"Verda managed inference, {self.verda.model or 'no model yet'}: "
                                              f"{self._inference[1]}"),
            ("risk_worker", "on", "polling for analyses"),
            ("keenable", "on" if keenable else "off",
             "keys configured, sourcing runs are live" if keenable else "no keys: runs stay queued"),
        ]
        for name, state, detail in rows:
            try:
                self.stdb.call("report_status", {"name": name, "state": state, "detail": detail}, retries=1)
            except ReducerError as e:
                log.warning("could not report status %s: %s", name, e)

    def check_inference(self) -> None:
        try:
            self._inference = ("on", f"key accepted, model {self.verda.pick_model()}")
        except VerdaError as e:
            self._inference = ("error", str(e)[:200])
            log.error("inference is not usable yet: %s", e)

    def serve(self) -> None:
        self.check_inference()
        self.report_status(force=True)
        log.info("risk worker polling every %.1f s, %r", self.poll_interval, self.verda)
        while True:
            try:
                if self.auto_runs:
                    self.queue_finished_runs()
                for a in self.queued():
                    before = self._inference
                    self.analyse(a)
                    if self._inference != before:
                        self.report_status(force=True)
                self.report_status()
            except ReducerError as e:
                log.error("database error, retrying: %s", e)
            time.sleep(self.poll_interval)
