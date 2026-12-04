// The program the fit check runs inside its Boat sandbox, kept as text because the server writes
// it into the sandbox for every check (so a change here needs no new sandbox image).
//
// Python 3, standard library only. KiCad's `pcbnew` module reads the board; without it (or when it
// fails) a small reader of the board file takes over, so the script also runs outside the image.
// It prints one line `FIT_RESULT <json>`; everything else on stdout and stderr is noise.
//
// Reads: job.json and board.zip (or board.kicad_pcb) in the working directory.
// Env: VERDA_KEY, VERDA_BASE, VERDA_MODEL (comma-separated, the first that answers is used).

export const FIT_SCRIPT = String.raw`
import glob, json, os, re, subprocess, sys, threading, time, urllib.error, urllib.parse, urllib.request, zipfile

T0 = time.time()
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"
SHEET_BUDGET = 28000      # characters of one datasheet handed to the model
SHEET_SECONDS = 45        # after this long no further datasheet link is tried; the model needs the rest
MAX_PADS = 160            # pads listed for the model; a larger part is cut off, and the result says so
KEYWORDS = ("pin configuration", "pin description", "pin function", "pinout", "pin assignment", "pin name",
            "terminal function", "terminal configuration", "pin no", "package", "ordering information",
            "absolute maximum", "recommended operating", "mechanical data", "land pattern")


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def finish(result):
    result.setdefault("pins", [])
    result.setdefault("issues", [])
    result.setdefault("packageMatch", None)
    result.setdefault("sources", {})
    result.setdefault("drc", None)
    result["seconds"] = round(time.time() - T0, 1)
    print("FIT_RESULT " + json.dumps(result), flush=True)
    sys.exit(0)


def unknown(summary, **more):
    finish({"verdict": "unknown", "summary": summary, **more})


# ---------- the board ----------

def find_board():
    if os.path.exists("board.zip"):
        try:
            with zipfile.ZipFile("board.zip") as z:
                names = [n for n in z.namelist() if n.lower().endswith(".kicad_pcb") and not n.startswith("__MACOSX")]
                if names:
                    z.extract(names[0], "board")
                    # The project file holds the board's own design rules; the rule check needs it.
                    pro = names[0][:-len(".kicad_pcb")] + ".kicad_pro"
                    if pro in z.namelist():
                        z.extract(pro, "board")
                    return os.path.join("board", names[0])
        except zipfile.BadZipFile:
            os.replace("board.zip", "board.kicad_pcb")   # a bare board sent under the zip name
    found = glob.glob("*.kicad_pcb")
    return found[0] if found else None


def pads_pcbnew(path, refs):
    import pcbnew
    board = pcbnew.LoadBoard(path)
    for ref in refs:
        fp = board.FindFootprintByReference(ref)
        if fp is None:
            continue
        pads = []
        origin = fp.GetPosition()
        for p in fp.Pads():
            pos, size = p.GetPosition(), p.GetSize()
            pads.append({"pad": p.GetNumber(), "net": p.GetNetname(),
                         "x": round(pcbnew.ToMM(pos.x - origin.x), 3), "y": round(pcbnew.ToMM(pos.y - origin.y), 3),
                         "w": round(pcbnew.ToMM(size.x), 3), "h": round(pcbnew.ToMM(size.y), 3)})
        return {"ref": ref, "footprint": fp.GetFPID().GetUniStringLibId() if hasattr(fp.GetFPID(), "GetUniStringLibId")
                else str(fp.GetFPID().GetLibItemName()), "value": fp.GetValue(), "pads": pads, "reader": "KiCad " + pcbnew.Version()}
    return None


def sexpr_blocks(text, head):
    """Yields every top-level-agnostic '(head ...)' block of a KiCad file as text."""
    i = 0
    needle = "(" + head
    while True:
        i = text.find(needle, i)
        if i < 0:
            return
        if text[i + len(needle)] not in " \t\r\n":
            i += 1
            continue
        depth, j, quoted = 0, i, False
        while j < len(text):
            c = text[j]
            if quoted:
                if c == "\\":
                    j += 1
                elif c == '"':
                    quoted = False
            elif c == '"':
                quoted = True
            elif c == "(":
                depth += 1
            elif c == ")":
                depth -= 1
                if depth == 0:
                    break
            j += 1
        yield text[i:j + 1]
        i = j + 1


def pads_plain(path, refs):
    text = open(path, encoding="utf-8", errors="replace").read()
    wanted = set(refs)
    for block in sexpr_blocks(text, "footprint"):
        m = re.search(r'\(property\s+"Reference"\s+"([^"]*)"', block) or re.search(r'\(fp_text\s+reference\s+"?([^"\s)]+)', block)
        if not m or m.group(1) not in wanted:
            continue
        name = re.match(r'\(footprint\s+"?([^"\s)]+)', block)
        value = re.search(r'\(property\s+"Value"\s+"([^"]*)"', block) or re.search(r'\(fp_text\s+value\s+"?([^"\s)]+)', block)
        pads = []
        for pad in sexpr_blocks(block, "pad"):
            num = re.match(r'\(pad\s+"?([^"\s)]*)"?', pad)
            at = re.search(r'\(at\s+(-?[\d.]+)\s+(-?[\d.]+)', pad)
            size = re.search(r'\(size\s+(-?[\d.]+)\s+(-?[\d.]+)', pad)
            net = re.search(r'\(net\s+\d+\s+"([^"]*)"', pad) or re.search(r'\(net\s+"([^"]*)"', pad)
            pads.append({"pad": num.group(1) if num else "", "net": net.group(1) if net else "",
                         "x": float(at.group(1)) if at else 0, "y": float(at.group(2)) if at else 0,
                         "w": float(size.group(1)) if size else 0, "h": float(size.group(2)) if size else 0})
        return {"ref": m.group(1), "footprint": name.group(1) if name else "", "value": value.group(1) if value else "",
                "pads": pads, "reader": "board file"}
    return None


def read_part(path, refs):
    try:
        part = pads_pcbnew(path, refs)
        if part:
            return part
    except Exception as e:  # no KiCad here, or it cannot open this board version
        log("pcbnew:", repr(e))
    return pads_plain(path, refs)


def run_drc(path, out):
    """KiCad's design rule check of the board as uploaded: the baseline the swap starts from.
    Only with the project file beside the board: without it KiCad checks against its default rules,
    and what it then reports says nothing about this board."""
    if not os.path.exists(path[:-len(".kicad_pcb")] + ".kicad_pro"):
        return
    try:
        subprocess.run(["kicad-cli", "pcb", "drc", "--format", "json", "--severity-error", "-o", "drc.json", path],
                       capture_output=True, timeout=110)
        report = json.load(open("drc.json"))
        # The sandbox has no footprint libraries, so "footprint differs from the library" findings say nothing about the board.
        real = [v for v in report.get("violations") or [] if not str(v.get("type", "")).startswith("lib_footprint")]
        out["drc"] = {"violations": len(real), "unconnected": len(report.get("unconnected_items") or [])}
        log("drc types:", sorted({str(v.get("type")) for v in real}))
    except Exception as e:
        log("drc:", repr(e))


# ---------- the datasheets ----------

def fetch(url, limit=30_000_000):
    # Some makers' sites refuse a request now and then; a second try a moment later mostly passes.
    for attempt in (0, 1):
        if time.time() - T0 > SHEET_SECONDS:
            raise TimeoutError("out of time for datasheets")
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*", "Accept-Language": "en-US,en;q=0.9"})
        try:
            with urllib.request.urlopen(req, timeout=15) as r:
                return r.read(limit), r.geturl()
        except urllib.error.HTTPError as e:
            if attempt == 1 or e.code not in (403, 429, 503):
                raise
            time.sleep(1.5)


def pdf_pages(data):
    name = "sheet-%d.pdf" % threading.get_ident()   # both parts' sheets are read at the same time
    open(name, "wb").write(data)
    out = subprocess.run(["pdftotext", "-layout", name, "-"], capture_output=True, timeout=60).stdout
    return [p for p in out.decode("utf-8", "replace").split("\f") if p.strip()]


def html_text(data):
    html = data.decode("utf-8", "replace")
    html = re.sub(r"(?is)<(script|style|noscript|svg)\b.*?</\1>", " ", html)
    return re.sub(r"[ \t]+", " ", re.sub(r"(?s)<[^>]+>", " ", html))


def pdf_links(data, base, mpn):
    html = data.decode("utf-8", "replace")
    links = [urllib.parse.urljoin(base, l) for l in re.findall(r'(?i)href=["\']([^"\']+\.pdf[^"\']*)["\']', html)]
    key = re.sub(r"[^a-z0-9]", "", mpn.lower())[:6]
    def rank(l):
        low = re.sub(r"[^a-z0-9]", "", l.lower())
        return (0 if key and key in low else 1, 0 if "datasheet" in low or "/ds/" in l.lower() else 1)
    seen, ordered = set(), []
    for l in sorted(links, key=rank):
        if l not in seen:
            seen.add(l)
            ordered.append(l)
    return ordered[:3]


def excerpt(pages):
    """The pages that talk about pins and the package, in page order, within the budget."""
    scored = []
    for i, page in enumerate(pages):
        low = page.lower()
        score = sum(low.count(k) for k in KEYWORDS) + (3 if i == 0 else 0)
        scored.append((score, i))
    keep, used = set(), 0
    for score, i in sorted(scored, key=lambda s: (-s[0], s[1])):
        size = min(len(pages[i]), 9000)
        if score == 0 or used + size > SHEET_BUDGET:
            continue
        keep.add(i)
        used += size
    return "\n".join("[page %d]\n%s" % (i + 1, pages[i][:9000]) for i in sorted(keep))


def datasheet(part):
    """Returns (text, url) of the first page of the part that yields a datasheet; a web page only as a last resort."""
    weak = None
    urls = [u for u in (part.get("urls") or [])[:8] if re.match(r"https?://", u or "")]
    # PDFs first: a datasheet itself beats a page that may link to one.
    for url in sorted(urls, key=lambda u: 0 if re.search(r"(?i)\.pdf($|[?#])", u) else 1):
        try:
            data, final = fetch(url)
            if data[:5] == b"%PDF-":
                pages = pdf_pages(data)
                if pages:
                    return excerpt(pages), final
                continue
            for link in pdf_links(data, final, part.get("mpn", "")):
                try:
                    pdf, pdf_url = fetch(link)
                    if pdf[:5] == b"%PDF-":
                        pages = pdf_pages(pdf)
                        if pages:
                            return excerpt(pages), pdf_url
                except Exception as e:
                    log("pdf link:", link, repr(e))
            text = html_text(data)
            if weak is None and len(text) > 1500:
                weak = (text[:SHEET_BUDGET // 2], final)
        except Exception as e:
            log("fetch:", url, repr(e))
    return weak or ("", "")


# ---------- the comparison ----------

SYSTEM = """You check whether a replacement electronic part can be soldered onto an existing circuit board in place of the original part, without changing the board.
You get: the footprint and the pads of the original part as KiCad read them from the board (pad number, the net the board connects it to, pad position and size in mm), and text from the datasheets of both parts.
Judge two things:
1. Package: does a package of the replacement match the footprint on the board (same pin count, pitch and body, compatible land pattern)?
2. Pins: for every pad, does the replacement's pin with that number do the same job as the original's, given the net the board connects it to? A pad with no net may differ if leaving it open is allowed. Power, ground, enable and feedback pins must match exactly.
Rules:
- Use only the datasheet text given. If it does not show the replacement's pin table or its package, the verdict is "unknown". Never guess a pinout from memory.
- "fits" only when the package matches and no connected pad has a conflict. "differs" when there is at least one definite conflict.
- Differences that keep the part working but need a look (voltage range, current limit, timing, an extra feature) go into "issues" and do not change a "fits" verdict, unless the nets on the board make them a definite conflict.
Answer with one JSON object and nothing else, its keys in this order:
{"pins": [{"pad": "1", "net": "GND", "original": "pin name and job in the original", "replacement": "pin name and job in the replacement", "ok": true}],
 "package_match": true | false | null,
 "issues": ["short sentences, most important first, at most 6"],
 "verdict": "fits" | "differs" | "unknown",
 "summary": "one plain sentence for the buyer, at most 160 characters, naming the decisive fact"}
Work through the pins first; the issues, the verdict and the summary must agree with them (name a pad only as the pins list has it).
"issues" holds only what the buyer has to act on or check: conflicts and real differences. Nothing that is the same in both parts, no reassurance. An empty list is a good answer.
List every pad when the part has up to 48 pads; otherwise list every pad that conflicts and up to 20 others."""


def ask_model(prompt):
    key = os.environ.get("VERDA_KEY", "")
    base = os.environ.get("VERDA_BASE", "https://inference.verda.com").rstrip("/")
    models = [m.strip() for m in os.environ.get("VERDA_MODEL", "").split(",") if m.strip()]
    if not key or not models:
        raise RuntimeError("no model key")
    last = None
    for model in models:
        if last is not None and time.time() - T0 > 70:   # the server waits 130 s for this script
            break
        body = json.dumps({"model": model, "stream": True, "max_tokens": 7000, "temperature": 0,
                           "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": prompt}]}).encode()
        req = urllib.request.Request(base + "/v1/chat/completions", data=body, headers={
            "Authorization": "Bearer " + key, "Content-Type": "application/json", "Accept": "text/event-stream"})
        try:
            content = []
            with urllib.request.urlopen(req, timeout=max(15, 118 - (time.time() - T0))) as r:
                for raw in r:
                    line = raw.decode("utf-8", "replace").strip()
                    if not line.startswith("data:") or line.endswith("[DONE]"):
                        continue
                    try:
                        delta = (json.loads(line[5:]).get("choices") or [{}])[0].get("delta") or {}
                    except ValueError:
                        continue
                    if delta.get("content"):
                        content.append(delta["content"])
            text = "".join(content)
            a, b = text.find("{"), text.rfind("}")
            if a >= 0 and b > a:
                return json.loads(text[a:b + 1]), model
            last = RuntimeError("the model gave no JSON")
        except urllib.error.HTTPError as e:
            last = RuntimeError("model HTTP %d" % e.code)   # the body may echo the key's project; keep it out
            log("model:", model, e.code)
        except Exception as e:
            last = e
            log("model:", model, repr(e))
    raise last or RuntimeError("no model answered")


def main():
    job = json.load(open("job.json"))
    original, replacement = job.get("original") or {}, job.get("replacement") or {}
    refs = [r for r in (job.get("refs") or []) if isinstance(r, str)][:40]
    path = find_board()
    if not path:
        unknown("The upload has no KiCad board (.kicad_pcb) to check against.")
    part = read_part(path, refs)
    if not part or not part["pads"]:
        unknown("None of %s is on this board, so there is nothing to check the replacement against." % ", ".join(refs[:4]))
    base = {"ref": part["ref"], "footprint": part["footprint"]}

    extra = {}
    drc = threading.Thread(target=run_drc, args=(path, extra), daemon=True)
    drc.start()
    sheets = {}
    def load(name, p):
        sheets[name] = datasheet(p)
    threads = [threading.Thread(target=load, args=(n, p)) for n, p in (("original", original), ("replacement", replacement))]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    sources = {k: v[1] for k, v in sheets.items() if v[1]}
    base["sources"] = sources
    if not sheets["replacement"][0]:
        drc.join(25)
        unknown("No datasheet could be read for %s, so its pins cannot be compared." % replacement.get("mpn", "the replacement"),
                drc=extra.get("drc"), **base)

    pads = part["pads"]
    table = "\n".join("%s\t%s\t%.2f\t%.2f\t%.2fx%.2f" % (p["pad"] or "-", p["net"] or "(no net)", p["x"], p["y"], p["w"], p["h"])
                      for p in pads[:MAX_PADS])
    prompt = "\n".join([
        "ORIGINAL PART: %s%s%s" % (original.get("mpn", ""), ", " + original["manufacturer"] if original.get("manufacturer") else "",
                                  ", package " + original["package"] if original.get("package") else ""),
        "REPLACEMENT PART: %s%s%s" % (replacement.get("mpn", ""), ", " + replacement["manufacturer"] if replacement.get("manufacturer") else "",
                                     ", package " + replacement["package"] if replacement.get("package") else ""),
        "",
        "ON THE BOARD (read by %s): designator %s, value %s, footprint %s, %d pads%s" % (
            part["reader"], part["ref"], part["value"], part["footprint"], len(pads),
            " (only the first %d are listed)" % MAX_PADS if len(pads) > MAX_PADS else ""),
        "pad\tnet\tx\ty\tsize",
        table,
        "",
        "DATASHEET OF THE ORIGINAL (%s):" % (sheets["original"][1] or "none found; judge from the board's nets and footprint"),
        sheets["original"][0] or "(none)",
        "",
        "DATASHEET OF THE REPLACEMENT (%s):" % sheets["replacement"][1],
        sheets["replacement"][0],
    ])
    try:
        answer, model = ask_model(prompt)
    except Exception as e:
        drc.join(25)
        unknown("The board and the datasheets were read, but the comparison did not finish (%s)." % str(e)[:80],
                drc=extra.get("drc"), **base)
    drc.join(max(1, 120 - (time.time() - T0)))

    verdict = answer.get("verdict") if answer.get("verdict") in ("fits", "differs", "unknown") else "unknown"
    pins = []
    for p in answer.get("pins") or []:
        if isinstance(p, dict):
            pins.append({"pad": str(p.get("pad", "")), "net": str(p.get("net", "")), "original": str(p.get("original", ""))[:160],
                         "replacement": str(p.get("replacement", ""))[:160], "ok": bool(p.get("ok", True))})
    # A "fits" with a conflicting pin contradicts itself: the pins decide.
    if verdict == "fits" and any(not p["ok"] and p["net"] not in ("", "(no net)") for p in pins):
        verdict = "differs"
    match = answer.get("package_match")
    finish({"verdict": verdict, "summary": str(answer.get("summary", ""))[:240] or "The comparison gave no summary.",
            "packageMatch": match if isinstance(match, bool) else None, "pins": pins[:200],
            "issues": [str(i)[:240] for i in (answer.get("issues") or []) if i][:6],
            "drc": extra.get("drc"), "model": model, **base})


try:
    main()
except SystemExit:
    raise
except Exception as e:
    log("fatal:", repr(e))
    unknown("The check stopped on an error in the sandbox.")
`;
