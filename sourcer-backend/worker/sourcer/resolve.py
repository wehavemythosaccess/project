"""Resolve BOM lines with one model call per run before any search, so that the searches look for the right thing.

For every line the model reads the part number cell and the description and says:
- `kind`: `mpn` (a manufacturer part number) or `generic` (a value and a package, no part number);
- for `mpn`: the part number as distributors list it for ordering and other spellings worth searching (`terms`),
  near variants that must not be matched (`exclude`), and whether the part is a commodity passive (`commodity`: a
  chip resistor, ceramic capacitor, ferrite bead, chip inductor or LED that any maker's part of the same value,
  package and rating replaces);
- for `generic`: the component type, the value in base units (ohm, farad, henry) or the colour of an LED, the
  package and tolerance, voltage or dielectric when given. From these the worker writes a canonical spec in the
  form the S1G regexes parse, e.g. `4.3kohm 0603 1% resistor`.

The result is a search aid only: the BOM's own part number (and the kind it was uploaded with) stays the line's
identity everywhere, so the line cache keys do not change. A line the model is unsure about, an answer that does
not pass the checks below, no VERDA_INFERENCE_API_KEY, a Verda error, a timeout or unparseable output leave the
line exactly as uploaded. Nothing here raises into the run.

A commodity line keeps its route (it is still searched by its part number) but gets no lifecycle: `S1` writes
`lifecycle` null for it, so an "obsolete" page about one maker's 10k 0603 resistor does not flag the line, start
the alternatives branch or become a risk finding. Besides the model, a fixed rule (`commodity_rule`: the part
number series of the common resistor, MLCC, ferrite bead and chip inductor lines, or a distributor-style
description such as "RES 10K OHM 1% 0603" or "CAP CER 100NF 50V X7R 0603") marks a line commodity, so this does not
depend on the model answering.

Python stdlib only.
"""
from __future__ import annotations

import json
import logging
import math
import os
import re
import threading
import time

from .verda import Verda, VerdaError

log = logging.getLogger("sourcer.resolve")

STAGE = "XR"                 # query stage of the per-shard record (X: helper, not shown as a step in the web app)
NOTE = "sourcer resolve: "   # prefix of every note of that record; a line note is NOTE + one JSON object
CHUNK = 40                   # lines per model call
MAX_TERMS = 2                # extra search spellings per mpn line (besides the BOM string)
MAX_EXCLUDE = 4              # excluded variants per mpn line
TYPES = {                    # component type -> word in the canonical spec (S1G's kind for the first four)
    "resistor": "resistor", "capacitor": "capacitor", "inductor": "inductor", "led": "LED",
    "ferrite_bead": "ferrite bead", "diode": "diode", "crystal": "crystal", "fuse": "fuse",
}
PACKAGES = re.compile(r"^(?:01005|0201|0402|0603|0805|1008|1206|1210|1806|1812|2010|2220|2512)$")

SYSTEM = """You prepare the lines of an electronics bill of materials for a distributor search.
Input: a JSON object {"lines": [{"id", "part", "description"}]}. "part" is the part number cell as the user wrote it;
it may hold a manufacturer part number, or only a value and a package (for example "4k3 0603", "0R18 0805",
"100pF C_0603_1608Metric", "LED red 0603"). "description" may be empty.

Answer with one JSON object {"lines": [...]}, one entry per input line, same "id", with these keys:
- "kind": "mpn" when "part" holds a manufacturer part number (even if the description says resistor or capacitor),
  "generic" when it holds only a value and package or a description of a standard passive part.
- "confidence": "high" when you are sure of every value you give (empty lists are fine), else "low".
For "mpn":
- "orderable": the full part number exactly as distributors list it for ordering (with the packaging or temperature
  suffix that is commonly stocked), only if it differs from "part" and you are sure it is the same device; else [].
  A list of at most 2 strings.
- "spellings": other spellings of the same device that distributor pages use (without "#", "+", or with the
  manufacturer prefix dropped or added); at most 2 strings, [] if none.
- "exclude": part numbers of near variants that differ in a way that matters (other voltage, other option letter,
  other grade) and that a search for "part" is likely to return; at most 4 strings, [] if none. Never list the part
  itself or a packaging variant of it (tape and reel "T", "+T", "#TR", "#PBF", TI reel letters R/T at the end,
  "-ND" style distributor numbers): those are the same device.
- "commodity": true when the part is a standard generic passive that any maker's part with the same value, package
  and ratings replaces: a fixed resistor (thick film, thin film, metal film, current sense), a ceramic capacitor
  (MLCC), a ferrite bead, a chip inductor or a plain indicator LED. Examples: RC0603FR-0710KL, CRCW060310K0FKEA,
  ERJ-3EKF1002V, GRM188R71H104KA93D, CL10A106MQ8NNNC, BLM18PG221SN1D. false for everything else: ICs, transistors,
  other diodes, crystals, connectors, electrolytic, tantalum and film capacitors, power inductors, resistor arrays
  and networks, potentiometers, thermistors, varistors, fuses.
For "generic":
- "type": one of resistor, capacitor, inductor, led, ferrite_bead, diode, crystal, fuse, other.
- "value": the value as a plain number in base units: ohms for resistors and ferrite beads (impedance), farads for
  capacitors, henries for inductors; null for LEDs or when not given. Read RKM codes: "4k3" = 4300, "0R18" = 0.18,
  "2R2" = 2.2, "1M" = 1000000; "100n" on a capacitor = 1e-7.
- "color": LED colour in lower case (red, green, blue, yellow, white, orange, amber), else null.
- "package": the imperial size code ("0603" for "C_0603_1608Metric" or "1608 metric"), else null.
- "tolerance", "voltage", "dielectric", "power": as given, for example "1%", "16V", "X7R", "0.1W"; null when not given.
Do not guess values that the line does not state. Return only the JSON object."""


# ---------------------------------------------------------------- checks and canonical forms

def norm(s: str) -> str:
    """Upper case letters and digits only (the dotless key the S1A page filter compares)."""
    return re.sub(r"[^A-Z0-9]", "", str(s).upper())


def _common_run(a: str, b: str) -> int:
    """Length of the longest common substring of a and b that contains a digit."""
    best = 0
    for i in range(len(a)):
        for j in range(len(b)):
            k = 0
            while i + k < len(a) and j + k < len(b) and a[i + k] == b[j + k]:
                k += 1
            if k > best and re.search(r"[0-9]", a[i:i + k]):
                best = k
    return best


def _packaging(k: str, m: str) -> bool:
    """k looks like a packaging form of m: m with one 'T' inserted (tape and reel, MCP2551T-I/SN for MCP2551-I/SN),
    or m with R and T swapped at the end (TI reel sizes, DRV8353SRTAR for DRV8353SRTAT)."""
    if len(k) == len(m) + 1:
        return any(k[i] == "T" and k[:i] + k[i + 1:] == m for i in range(len(k)))
    return len(k) == len(m) > 5 and k[:-1] == m[:-1] and {k[-1], m[-1]} == {"R", "T"}


def _strings(v, limit: int) -> list[str]:
    if isinstance(v, str):
        v = [v]
    if not isinstance(v, list):
        return []
    out = []
    for x in v:
        if isinstance(x, str) and 3 <= len(x.strip()) <= 40 and "'" not in x:
            out.append(x.strip())
    return out[:limit * 2]


def _num(x: float) -> str:
    """4.3 -> '4.3', 100.0 -> '100', 2.2000001 -> '2.2'."""
    return f"{round(x, 3):g}"


def format_value(ctype: str, value) -> str | None:
    """The value in the unit form the S1G value regex reads: 180mohm, 10ohm, 4.3kohm, 1Mohm; 100pF, 100nF, 4.7uF;
    10nH, 4.7uH, 1mH. (Measured on LCSC: '180mohm 0805 resistor' found three 180 mΩ parts, '180m' and '180mΩ' fewer
    or wrong ones.)"""
    try:
        v = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(v) or v <= 0:
        return None
    if ctype in ("resistor", "ferrite_bead"):
        for scale, unit in ((1e6, "Mohm"), (1e3, "kohm"), (1.0, "ohm"), (1e-3, "mohm")):
            if v >= scale * 0.9999 or unit == "mohm":
                return _num(v / scale) + unit
    if ctype == "capacitor" and v < 1:
        for scale, unit in ((1e-6, "uF"), (1e-9, "nF"), (1e-12, "pF")):
            if v >= scale * 0.9999 or unit == "pF":
                return _num(v / scale) + unit
    if ctype == "inductor" and v < 10:
        for scale, unit in ((1e-3, "mH"), (1e-6, "uH"), (1e-9, "nH")):
            if v >= scale * 0.9999 or unit == "nH":
                return _num(v / scale) + unit
    return None


def _token(v, pattern: str) -> str | None:
    if not isinstance(v, str):
        return None
    v = v.strip().replace(" ", "")
    return v if re.fullmatch(pattern, v, re.I) else None


def generic_spec(a: dict) -> tuple[str, str] | None:
    """(canonical spec, type word) of a generic answer, or None when it lacks what a search needs."""
    ctype = str(a.get("type") or "").strip().lower()
    if ctype not in TYPES:
        return None
    if ctype == "led":
        color = str(a.get("color") or "").strip().lower()
        if color not in ("red", "green", "blue", "yellow", "white", "orange", "amber", "pink", "purple", "cyan"):
            return None
        head = color
    else:
        head = format_value(ctype, a.get("value"))
        if head is None:
            return None
    parts = [head]
    pkg = str(a.get("package") or "").strip()
    if pkg:
        if not PACKAGES.match(pkg):
            return None                      # a package we cannot write as S1G's 4-digit token: keep the line as is
        parts.append(pkg)
    for key, pattern in (("dielectric", r"X[5-8][RSTPV]|C0G|NP0|Y5V|Z5U"), ("voltage", r"\d+(\.\d+)?k?V"),
                         ("tolerance", r"±?\d+(\.\d+)?%"), ("power", r"\d+(\.\d+)?m?W|\d+/\d+W")):
        t = _token(a.get(key), pattern)
        if t:
            parts.append(t.upper() if key == "dielectric" else t)
    parts.append(TYPES[ctype])
    return " ".join(parts), TYPES[ctype]


# Part number series of commodity passives (resistors, MLCCs, ferrite beads, chip inductors), matched on the upper-case
# part number with spaces removed. A series that also holds non-commodity parts is not listed.
_SIZE = r"(?:01005|0201|0402|0603|0805|1206|1210|1812|2010|2512)"
_COMMODITY_MPN = re.compile("|".join((
    rf"^(?:RC|RT|AC|RL){_SIZE}[A-Z]",                          # Yageo resistors (RC0603FR-0710KL)
    rf"^CC{_SIZE}[A-Z]",                                       # Yageo MLCC (CC0603KRX7R9BB104)
    rf"^(?:CRCW|TNPW|RCG|RCS){_SIZE}",                         # Vishay resistors
    r"^ERJ-?[0-9A-Z]{2,3}[A-Z]{2,3}\d", r"^ERA-?\d[A-Z]",     # Panasonic resistors (ERJ-3EKF1002V, ERA-3AEB103V)
    r"^ECJ-?\d",                                              # Panasonic MLCC
    rf"^(?:RMCF|RNCP|RNCS){_SIZE}",                            # Stackpole resistors
    r"^RK73[BHZ]\d",                                          # KOA resistors
    rf"^CR{_SIZE}-", rf"^CRG{_SIZE}",                          # Bourns and TE resistors
    rf"^{_SIZE}W[A-Z]{{1,2}}\d",rf"^{_SIZE}(?:YC|ZC|5C|3C|1C|DC|XC)\d{{3}}",   # UniOhm resistors, Kyocera AVX MLCC
    r"^RC(?:1005|1608|2012|3216)[A-Z]",                        # Samsung resistors
    r"^CL(?:03|05|10|21|31|32)[ABC]\d",                       # Samsung MLCC (CL10A106MQ8NNNC)
    r"^(?:GRM|GCM|GRT|GCJ|GJM)\d{3}", r"^BLM\d{2}[A-Z]{2}\d", r"^LQ[GWP]\d{2}[A-Z]",   # Murata MLCC, beads, chip L
    r"^C(?:0402|0603|0805|1206|1210)C\d",                     # KEMET MLCC (C0603C104K5RACTU)
    r"^C(?:0603|1005|1608|2012|3216|3225)[A-Z0-9]{3}", r"^CGA\d[A-Z]", r"^(?:MPZ|MMZ)\d{4}",   # TDK MLCC, beads
    r"^(?:EMK|JMK|LMK|TMK|UMK|GMK)\d{3}",                     # Taiyo Yuden MLCC
    r"^8850\d{8}", r"^74279\d{2}",                           # Wurth MLCC, ferrite beads
)))
# Distributor-style descriptions of commodity passives, and the words that rule a line out.
_COMMODITY_DESC = re.compile(
    r"\b(?:res(?:istor)?|thick film|thin film|metal film)\b"
    r"|\bmlcc\b|\bcap(?:acitor)?\b.*\b(?:cer(?:amic)?|x[5-8][rstpv]|c0g|np0)\b"
    r"|\b(?:cer(?:amic)?|x[5-8][rstpv]|c0g|np0)\b.*\bcap(?:acitor)?\b"
    r"|\bferrite\b|\bchip bead\b", re.I)
_NOT_COMMODITY = re.compile(
    r"array|network|\bnet\b|potentiometer|\bpot\b|trimmer|\btrim|rheostat|thermistor|varistor|\bntc\b|\bptc\b"
    r"|fuse|electrolytic|\balum|tantalum|polymer|super ?cap|feed.?through|\besd\b|\btvs\b|crystal|resonator"
    r"|\bfilm cap|connector|\bic\b|regulator", re.I)


def commodity_rule(mpn: str, description: str | None) -> bool:
    """True when the part number is in a commodity passive series, or the description is a distributor-style one
    of a commodity passive (and nothing in the line names an array, a potentiometer, a thermistor and the like)."""
    key = re.sub(r"\s+", "", str(mpn or "").upper())
    text = f"{mpn or ''} {description or ''}"
    if _NOT_COMMODITY.search(text):
        return False
    return bool(_COMMODITY_MPN.match(key) or (description and _COMMODITY_DESC.search(description)))


def check(line: dict, a: dict) -> dict | None:
    """The resolution of one line from the model's answer for it, or None (line stays as uploaded)."""
    if not isinstance(a, dict) or str(a.get("confidence") or "").lower() != "high":
        return None
    kind = str(a.get("kind") or "").lower()
    bom = str(line["mpn"])
    if kind == "mpn":
        bom_key = norm(bom)
        keys, terms = {bom_key}, []
        for t in _strings(a.get("orderable"), MAX_TERMS) + _strings(a.get("spellings"), MAX_TERMS):
            k = norm(t)
            # same device: shares a run of at least 5 characters with a digit with the BOM string. A term inside the
            # BOM string (LT6654AIS6-3 for LT6654AIS6-3#TRMPBF) would only widen the page filter to its variants
            # (LT6654AIS6-3.3): dropped
            if re.search(r"-ND$", t, re.I):
                continue                     # a DigiKey catalogue number, not a manufacturer part number
            if (len(k) >= 4 and k not in keys and k not in bom_key
                    and _common_run(k, bom_key) >= min(5, len(bom_key))):
                keys.add(k)
                terms.append(t)
            if len(terms) == MAX_TERMS:
                break
        exclude = []
        for t in _strings(a.get("exclude"), MAX_EXCLUDE):
            k = norm(t)
            # an excluded key inside one of ours would throw away the right pages too, and so would a packaging form
            # of ours (the same device)
            if len(k) >= 4 and k not in exclude and not any(k in m or _packaging(k, m) for m in keys):
                exclude.append(k)
            if len(exclude) == MAX_EXCLUDE:
                break
        commodity = a.get("commodity") is True
        if not terms and not exclude and not commodity and line.get("kind") != "generic":
            return None                      # nothing to change
        out = {"kind": "mpn", "terms": terms, "exclude": exclude}
        if commodity:
            out["commodity"] = True
        return out
    if kind == "generic":
        spec = generic_spec(a)
        if not spec:
            return None
        return {"kind": "generic", "spec": spec[0], "type": spec[1]}
    return None


# ---------------------------------------------------------------- the call

def _answer(text: str) -> dict:
    text = text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```[a-zA-Z]*\s*|\s*```$", "", text)
    try:
        value = json.loads(text)
    except ValueError:
        start, end = text.find("{"), text.rfind("}")
        if start < 0 or end <= start:
            raise ValueError("the answer holds no JSON object") from None
        value = json.loads(text[start:end + 1])
    if not isinstance(value, dict) or not isinstance(value.get("lines"), list):
        raise ValueError("the answer has no lines list")
    return {a.get("id"): a for a in value["lines"] if isinstance(a, dict)}


def _ask(client: Verda, chunk: list[dict], out: dict, errors: list[str]) -> None:
    payload = {"lines": [{"id": x["line_id"], "part": x["mpn"], "description": x.get("description") or ""}
                         for x in chunk]}
    try:
        reply = client.chat([{"role": "system", "content": SYSTEM},
                             {"role": "user", "content": json.dumps(payload, ensure_ascii=False)}],
                            max_tokens=max(2000, 250 * len(chunk)), json_mode=True,
                            reasoning_effort=os.environ.get("SOURCER_RESOLVE_REASONING_EFFORT") or None, retries=0,
                            temperature=0)
        answers = _answer(reply.content)
    except (VerdaError, ValueError) as e:
        errors.append(str(e)[:200])
        return
    except Exception as e:                                # noqa: BLE001 - the run goes on unchanged
        errors.append(f"{type(e).__name__}: {e}"[:200])
        return
    for x in chunk:
        out[x["line_id"]] = answers.get(x["line_id"], answers.get(str(x["line_id"])))


def resolve(lines: list[dict], timeout_s: float = 20.0, client: Verda | None = None) -> tuple[dict[int, dict], str]:
    """Resolutions by line id (only lines that change) and one summary text. Never raises; waits at most
    about timeout_s (the model calls of all chunks run in parallel; unfinished ones are abandoned)."""
    if not lines:
        return {}, "no lines"
    if client is None:
        if not (os.environ.get("VERDA_INFERENCE_API_KEY") or "").strip():
            return {}, "skipped: VERDA_INFERENCE_API_KEY is not set, lines are searched as uploaded"
        client = Verda(timeout=timeout_s)
    t0 = time.monotonic()
    answers: dict[int, dict] = {}
    errors: list[str] = []
    picked = threading.Lock()

    def target(chunk: list[dict]) -> None:
        try:
            with picked:                                  # one models() request, not one per chunk
                client.pick_model()
        except Exception as e:                            # noqa: BLE001
            errors.append(str(e)[:200])
            return
        _ask(client, chunk, answers, errors)

    threads = [threading.Thread(target=target, args=(lines[i:i + CHUNK],), daemon=True, name=f"resolve-{i // CHUNK}")
               for i in range(0, len(lines), CHUNK)]
    for t in threads:
        t.start()
    deadline = t0 + timeout_s
    for t in threads:
        t.join(max(0.0, deadline - time.monotonic()))
    late = sum(t.is_alive() for t in threads)
    out: dict[int, dict] = {}
    for x in lines:
        r = check(x, dict(answers).get(x["line_id"]))
        if r:
            out[x["line_id"]] = r
    secs = time.monotonic() - t0
    model = client.model or "?"
    text = f"model {model}, {len(out)} of {len(lines)} lines resolved in {secs:.1f} s"
    if late:
        text += f"; {late} of {len(threads)} calls timed out after {timeout_s:.0f} s"
    if errors:
        text += f"; {len(errors)} calls failed: {errors[0]}"
    if late or errors:
        text += " (those lines are searched as uploaded)"
    return out, text


# ---------------------------------------------------------------- the run

def apply(lines: list[dict], res: dict[int, dict]) -> list[dict]:
    """Copies of the lines with `resolve` (the resolution), `route` (the kind the pipeline routes the line by) and
    `commodity` (an mpn line of a commodity passive: the model said so or `commodity_rule` matches) set. `mpn` and
    `kind` stay as uploaded."""
    out = []
    for x in lines:
        r = res.get(x["line_id"])
        y = dict(x)
        y["route"] = r["kind"] if r else ("generic" if x.get("kind") == "generic" else "mpn")
        y["commodity"] = y["route"] == "mpn" and bool((r and r.get("commodity"))
                                                      or commodity_rule(x["mpn"], x.get("description")))
        if r:
            y["resolve"] = r
        out.append(y)
    return out


def notes(lines: list[dict], res: dict[int, dict], summary: str) -> list[str]:
    """Query notes of one shard's XR record: the summary, then one JSON object per resolved line."""
    out = [NOTE + summary]
    for x in lines:
        r = res.get(x["line_id"])
        if r:
            out.append(NOTE + json.dumps({"line_id": x["line_id"], "bom": x["mpn"], **r}, ensure_ascii=False,
                                         separators=(",", ":")))
    return out


def from_notes(rows: list[dict]) -> tuple[dict[int, dict], set[str]]:
    """Resolutions recorded by earlier XR records of a run (resume), and the shard labels that have one."""
    res: dict[int, dict] = {}
    shards: set[str] = set()
    for q in rows:
        if q.get("stage") != STAGE or q.get("status") != "done":
            continue
        shards.add(str(q.get("shard_label")))
        for n in q.get("notes") or []:
            if not n.startswith(NOTE + "{"):
                continue
            try:
                d = json.loads(n[len(NOTE):])
                res[int(d["line_id"])] = {k: v for k, v in d.items() if k not in ("line_id", "bom")}
            except (ValueError, KeyError, TypeError):
                continue
    return res, shards


def for_run(run_id: str, lines: list[dict], shards: list[dict], stdb, timeout_s: float, enabled: bool = True
            ) -> list[dict]:
    """Resolve the lines of a run's shards once and record the result per shard (zero-cost XR query with the
    resolution in its notes). A resumed run takes the resolution recorded before, so that its queries keep
    their SQL and are reused. Returns the lines with `route` (and `resolve`) set. Never raises."""
    from .stdb import RunWriter                           # late: stdb is not needed for the offline CLI
    wanted = {i for s in shards for i in s["line_ids"]}
    todo = [x for x in lines if x["line_id"] in wanted]
    try:
        prior = stdb.sql("SELECT * FROM query WHERE run_id = '%s' AND stage = '%s'"
                         % (run_id.replace("'", "''"), STAGE))
    except Exception as e:                                # noqa: BLE001
        log.warning("run=%s: earlier resolve records could not be read: %s", run_id, e)
        prior = []
    res, recorded = from_notes(prior)
    if recorded:
        summary = f"taken from the earlier attempt of this run ({len(res)} lines resolved)"
    elif not enabled:
        res, summary = {}, "off (SOURCER_RESOLVE=0), lines are searched as uploaded"
    else:
        try:
            res, summary = resolve(todo, timeout_s)
        except Exception as e:                            # noqa: BLE001 - must never fail a run
            res, summary = {}, f"failed: {type(e).__name__}: {str(e)[:200]}, lines are searched as uploaded"
    log.info("run=%s resolve: %s", run_id, summary)
    by_id = {x["line_id"]: x for x in lines}
    for s in shards:
        if s["label"] in recorded:
            continue
        try:
            shard_lines = [by_id[i] for i in s["line_ids"] if i in by_id]
            w = RunWriter(stdb, run_id, s["label"], s["key_label"])
            attempt = 1 + max((int(q.get("attempt") or 0) for q in prior if q.get("shard_label") == s["label"]),
                              default=0)
            qk = w.begin(STAGE, 0, attempt, [x["line_id"] for x in shard_lines], "resolve",
                         json.dumps({str(k): v for k, v in sorted(res.items())}, sort_keys=True))
            w.done(qk, notes=notes(shard_lines, res, summary), duration_ms=0, cost_usd=0.0, n_queries=0)
        except Exception as e:                            # noqa: BLE001 - the record is only a trace
            log.warning("run=%s shard=%s: resolve record not written: %s", run_id, s["label"], e)
    return apply(lines, res)
