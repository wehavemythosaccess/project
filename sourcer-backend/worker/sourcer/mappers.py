"""Map canonical stage rows (CONTRACT.md, "Canonical output columns") to reducer row objects.

One function per ingested stage plus the dispatcher map_rows(stage, rows). Every function
takes one row dict and returns the snake_case wire object of the reducer's row type.

Rules:
  * optional fields are wrapped with opt(); plain fields are the identity/discriminator ones
    (line_id, role, candidate_mpn, verdict, drop_in, orig_mpn, alt_mpn, check_status, and the url of a
    check). The module's input types (module/src/index.ts) are the source of truth: a field it declares
    optional is sent as opt(), one it does not know is rejected;
  * conversions never raise: a bad number/date/bool becomes None (and the original column is kept
    in extra_json); a row is never dropped;
  * columns without a typed field stay verbatim in extra_json (a JSON object string).
"""
import json
import math
import re
from datetime import date, datetime
from urllib.parse import urljoin, urlparse

from .stdb import opt

_MAX_EXACT = 2 ** 53
_U32_MAX = 2 ** 32 - 1
_NUM_RE = re.compile(r"[-+]?\d{1,3}(?:[,   ']\d{3})+(?:\.\d+)?|[-+]?\d+(?:\.\d+)?|[-+]?\.\d+")
_DEC_COMMA_RE = re.compile(r"^\s*[-+]?\d+,\d{1,2}(?!\d)")
_DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")
_EVIDENCE_MAX = 400


# ---------------------------------------------------------------- scalar conversions

def _num(v):
    """Number or None. Integral values come back as int (valid for u32 and f64 alike)."""
    try:
        if v is None or isinstance(v, bool):
            return None
        if isinstance(v, (list, tuple)):
            return _num(v[0]) if len(v) == 1 else None
        if isinstance(v, dict):
            return None
        if isinstance(v, (int, float)):
            x = float(v)
        else:
            s = str(v).strip()
            if _DEC_COMMA_RE.match(s):
                s = s.replace(",", ".", 1)
            m = _NUM_RE.search(s)
            if not m:
                return None
            x = float(re.sub(r"[,   ']", "", m.group(0)))
        if not math.isfinite(x):
            return None
        if x == int(x) and abs(x) < _MAX_EXACT:
            return int(x)
        return x
    except Exception:
        return None


def _uint(v):
    """Non-negative integer (u32 range) or None."""
    x = _num(v)
    if x is None:
        return None
    return int(min(max(round(x), 0), _U32_MAX))


def _str(v):
    if v is None:
        return None
    if isinstance(v, bytes):
        v = v.decode(errors="replace")
    if isinstance(v, (list, tuple, dict)):
        try:
            v = json.dumps(v, ensure_ascii=False, default=str)
        except Exception:
            v = str(v)
    s = str(v).strip()
    return s or None


def _bool(v):
    if isinstance(v, bool):
        return v
    if isinstance(v, (int, float)) and v in (0, 1):
        return bool(v)
    if isinstance(v, str):
        s = v.strip().lower()
        if s in ("true", "t", "yes", "y", "1"):
            return True
        if s in ("false", "f", "no", "n", "0"):
            return False
    return None


def _date(v):
    """ISO date string (YYYY-MM-DD) or None."""
    if isinstance(v, datetime):
        return v.date().isoformat()
    if isinstance(v, date):
        return v.isoformat()
    s = _str(v)
    if s:
        m = _DATE_RE.search(s)
        if m:
            try:
                return date.fromisoformat(m.group(0)).isoformat()
            except ValueError:
                return None
    return None


def _maybe_json(v):
    """A string that holds a JSON array/object is parsed; anything else is returned unchanged."""
    if isinstance(v, str):
        s = v.strip()
        if s[:1] in ("[", "{"):
            try:
                return json.loads(s)
            except Exception:
                pass
    return v


def _flat(v):
    """Flatten nested lists/tuples into a flat list of non-None leaves."""
    v = _maybe_json(v)
    if v is None:
        return []
    if isinstance(v, (list, tuple, set)):
        out = []
        for x in v:
            out.extend(_flat(x))
        return out
    return [v]


def _strlist(v, cut=None):
    out = []
    for x in _flat(v):
        s = _str(x)
        if s:
            out.append(s[:cut] if cut else s)
    return out


def _domain(url):
    s = _str(url)
    if not s:
        return None
    try:
        host = urlparse(s if "//" in s else "//" + s).hostname
        return host.removeprefix("www.") if host else None
    except Exception:
        return None


def _struct_get(x, key, idx):
    """Field of a struct that may arrive as dict or as positional list."""
    if isinstance(x, dict):
        return x.get(key)
    if isinstance(x, (list, tuple)) and len(x) > idx:
        return x[idx]
    return None


def _breaks_from_list(v):
    out = []
    for b in _flat_structs(v):
        if isinstance(b, dict):
            q = _num(b.get("q", b.get("qty")))
            p = _num(b.get("p", b.get("price")))
        else:
            q, p = _num(_struct_get(b, "q", 0)), _num(_struct_get(b, "p", 1))
        if q is not None and p is not None:
            out.append({"qty": q, "price": p})
    return out


def _flat_structs(v):
    """List of structs from a list / JSON string; a lone struct becomes a one-element list."""
    v = _maybe_json(v)
    if v is None:
        return []
    if isinstance(v, dict):
        return [v]
    if isinstance(v, (list, tuple)):
        # a single positional struct [q, p] vs a list of structs
        if v and all(not isinstance(x, (list, tuple, dict)) for x in v) and len(v) == 2:
            return [v]
        return list(v)
    return []


def _breaks_from_str(v):
    out = []
    s = _str(v) if not isinstance(v, (list, tuple, dict)) else None
    for part in (s or "").split(";"):
        if "=" in part:
            q, p = part.split("=", 1)
            qn, pn = _num(q), _num(p)
            if qn is not None and pn is not None:
                out.append({"qty": qn, "price": pn})
    return out


def _clean(v):
    """JSON-safe copy: non-finite floats become strings, unknown types str(), keys str()."""
    if isinstance(v, float):
        return v if math.isfinite(v) else str(v)
    if isinstance(v, dict):
        return {str(k): _clean(x) for k, x in v.items()}
    if isinstance(v, (list, tuple, set)):
        return [_clean(x) for x in v]
    if v is None or isinstance(v, (str, int, bool)):
        return v
    return str(v)


def _dumps(d):
    return json.dumps(_clean(d), ensure_ascii=False, sort_keys=True, allow_nan=False)


# ---------------------------------------------------------------- row accessor

class _Row:
    """Reads columns of one row and tracks which ones are fully represented by typed fields."""

    def __init__(self, row):
        self.row = row if isinstance(row, dict) else {"_raw": row}
        self.used = set()
        self.lost = set()  # consumed but not converted: also kept in extra_json

    def raw(self, *cols):
        for c in cols:
            self.used.add(c)
        for c in cols:
            v = self.row.get(c)
            if v is not None:
                return v
        return None

    def _conv(self, conv, cols):
        v = self.raw(*cols)
        r = conv(v)
        if v is not None and r is None:
            self.lost.update(cols)
        return r

    def s(self, *cols):
        return self._conv(_str, cols)

    def n(self, *cols):
        return self._conv(_num, cols)

    def u(self, *cols):
        return self._conv(_uint, cols)

    def b(self, *cols):
        return self._conv(_bool, cols)

    def d(self, *cols):
        return self._conv(_date, cols)

    def extra(self, error=None):
        d = {k: v for k, v in self.row.items() if k not in self.used or k in self.lost}
        if error:
            d["_map_error"] = error
        return _dumps(d)


# ---------------------------------------------------------------- stage mappers

def map_seed(row):
    """S0 -> SeedIn"""
    r = _Row(row)
    out = {"line_id": r.u("line_id") or 0, "mpn": r.s("mpn") or "", "qty_per_board": r.u("qty_per_board") or 0,
           "description": opt(r.s("description")), "ref_price_usd": opt(r.n("ref_price_usd")),
           "kind": "generic" if r.s("kind") == "generic" else "mpn"}
    out["extra_json"] = r.extra()
    return out


def _sources(v):
    out = []
    for x in _flat_structs(v):
        if x is None or (isinstance(x, (list, tuple)) and not x):
            continue
        out.append({"url": _str(_struct_get(x, "u", 0)) or "",
                    "raw": opt(_str(_struct_get(x, "raw", 1))),
                    "quote": opt(_str(_struct_get(x, "ev", 2)))})
    return out


def map_prelim(row):
    """S1 -> PrelimIn"""
    r = _Row(row)
    out = {"line_id": r.u("line_id") or 0, "orderable_mpn": opt(r.s("orderable_mpn")),
           "manufacturer": opt(r.s("manufacturer")), "pkg": opt(r.s("package")), "func": opt(r.s("function")),
           "lifecycle": opt(r.s("lifecycle")), "n_pages": opt(r.u("n_pages")),
           "median_usd": opt(r.n("median_usd_unit_price")), "lead_time": opt(r.s("auth_lead_time", "lead_time")),
           "datasheet_url": opt(r.s("datasheet_url")),
           "product_url": opt(r.s("product_url"))}
    src = r.raw("lifecycle_sources")
    out["sources"] = _sources(src)
    out["extra_json"] = r.extra()
    return out


def _link(value, base=None):
    """An absolute http(s) URL, or None: a relative link read from a page (buy_url) is resolved against the page's
    URL `base`; anything else that is not an http(s) URL with a host is dropped (the document schema wants a URI)."""
    if not isinstance(value, str) or not value.strip():
        return None
    v = value.strip().replace(" ", "%20")
    if not re.match(r"^https?://", v, re.I) and base:
        v = urljoin(base, v)
    u = urlparse(v)
    if "email-protection" in v:
        return None
    return v if u.scheme in ("http", "https") and u.netloc and "." in u.netloc else None


def map_offer(row):
    """S3 / S3B / S6 -> OfferIn"""
    r = _Row(row)
    url = r.s("url")
    domain = r.s("domain") or _domain(url)
    stock_raw = r.raw("stock")
    breaks = _breaks_from_list(r.raw("breaks"))
    pb = r.raw("price_breaks")
    if not breaks:
        breaks = _breaks_from_str(pb)
    out = {
        "line_id": r.u("line_id") or 0,
        "role": r.s("role") or "original",
        "candidate_mpn": r.s("search_mpn") or "",
        "src": opt(r.s("src")),
        "distributor": opt(r.s("distributor")),
        "dist_key": opt(r.s("dist_key")),
        "supplier_pn": opt(r.s("supplier_pn")),
        "seller_class": opt(r.s("seller_class") or "unknown"),
        "offered_mpn": opt(r.s("offered_mpn")),
        "url": opt(url),
        "domain": opt(domain),
        "stock": opt(r.n("stock_n")),
        "stock_n": opt(r.n("stock_n")),
        "stock_raw": opt(_str(stock_raw)),
        "moq": opt(r.n("moq")),
        "currency": opt(r.s("currency")),
        "price_breaks": breaks,
        "need_qty": opt(r.n("need_qty")),
        "order_qty": opt(r.n("order_qty")),
        "unit_price_at_need": opt(r.n("unit_price_at_need")),
        "lead_weeks": opt(r.n("lead_weeks")),
        "packaging": opt(r.s("packaging")),
        "order_multiple": opt(r.n("order_multiple")),
        "full_reel_qty": opt(r.n("full_reel_qty")),
        "dispatch_days": opt(r.n("dispatch_days")),
        "factory_lead_weeks": opt(r.n("factory_lead_weeks")),
        "next_incoming_date": opt(r.d("next_incoming_date")),
        "next_incoming_qty": opt(r.n("next_incoming_qty")),
        "ships_from": opt(r.s("ships_from")),
        "date_code": opt(r.s("date_code")),
        "condition": opt(r.s("condition")),
        "warranty_claim": opt(r.s("warranty_claim")),
        "buy_url": opt(_link(r.s("buy_url"), url)),
        "search_url": opt(_link(r.s("search_url"))),
        "eta_basis": opt(r.s("eta_basis")),
        "eta_earliest": opt(r.d("eta_earliest")),
        "eta_latest": opt(r.d("eta_latest")),
        "dispatch_days_used": opt(r.n("dispatch_days_used")),
        "transit_days_used": opt(r.n("transit_days_used")),
        "outside_eu": opt(r.b("outside_eu")),
        "shipping_basis": opt(r.s("shipping_basis")),
        "flags": _strlist(r.raw("flags")),
        "stock_evidence": _strlist(r.raw("stock_evidence"), _EVIDENCE_MAX),
        "price_evidence": _strlist(r.raw("price_breaks_evidence"), _EVIDENCE_MAX),
    }
    out["extra_json"] = r.extra()
    return out


def map_verdict(row):
    """S4 / S6V -> VerdictIn"""
    r = _Row(row)
    out = {"line_id": r.u("line_id") or 0, "role": r.s("role") or "original",
           "candidate_mpn": r.s("mpn") or "", "verdict": r.s("verdict") or "NO_DATA",
           "need_qty": opt(r.n("need_qty")), "total_standard_stock": opt(r.n("total_auth_stock")),
           "best_dist": opt(r.s("best_auth_dist")), "best_mpn": opt(r.s("best_auth_mpn")),
           "best_unit_usd": opt(r.n("best_auth_unit_usd")), "best_ext_usd": opt(r.n("best_auth_ext_usd")),
           "best_url": opt(r.s("best_auth_url")), "ref_price": opt(r.n("ref_price")),
           "price_ratio": opt(r.n("price_ratio")), "lead_weeks_min": opt(r.n("auth_lead_weeks_min")),
           "max_broker_stock": opt(r.n("max_broker_stock")), "min_broker_usd": opt(r.n("min_broker_usd")),
           "n_offers": opt(r.u("n_offers")),
           "eta_standard_earliest": opt(r.d("eta_standard_earliest")),
           "eta_overall_earliest": opt(r.d("eta_overall_earliest")),
           "eta_standard_url": opt(r.s("eta_standard_url")), "eta_overall_url": opt(r.s("eta_overall_url"))}
    out["extra_json"] = r.extra()
    return out


def map_alternative(row):
    """S5 -> AltIn"""
    r = _Row(row)
    out = {"line_id": r.u("line_id") or 0, "orig_mpn": r.s("mpn") or "", "alt_mpn": r.s("search_mpn") or "",
           "alt_manufacturer": opt(r.s("alt_manufacturer")), "drop_in": r.s("drop_in") or "unverified",
           "tag_basis": opt(r.s("tag_basis")), "diff_class": opt(r.s("diff_class")),
           "pkg_match": opt(r.s("pkg_match")), "alt_pkg": opt(r.s("alt_pkg")),
           "orderable": opt(r.b("orderable")), "relations": opt(r.s("relations")),
           "compat": opt(r.s("compat")), "diffs": opt(r.s("diffs")), "n_pages": opt(r.u("n_pages")),
           "n_hosts": opt(r.u("n_hosts")), "evidence": _strlist(r.raw("evidence")),
           "urls": _strlist(r.raw("urls"))}
    r.raw("role")  # always 'alternative'; implied by the stage
    out["extra_json"] = r.extra()
    return out


def map_check(row):
    """S8 -> CheckIn"""
    r = _Row(row)
    out = {"line_id": r.u("line_id") or 0, "role": r.s("role") or "original",
           "candidate_mpn": r.s("search_mpn") or "", "url": r.s("url") or "",
           "distributor": opt(r.s("distributor")), "check_status": r.s("check_status") or "unreadable",
           "prev_stock_n": opt(r.n("prev_stock_n")), "fresh_stock_n": opt(r.n("fresh_stock_n")),
           "prev_unit_price": opt(r.n("prev_unit_price")), "fresh_unit_price": opt(r.n("fresh_unit_price")),
           "fresh_evidence": _strlist(r.raw("fresh_evidence"), _EVIDENCE_MAX)}
    out["extra_json"] = r.extra()
    return out


MAPPERS = {"S0": map_seed, "S1": map_prelim, "S3": map_offer, "S3B": map_offer, "S6": map_offer,
           "S4": map_verdict, "S6V": map_verdict, "S5": map_alternative, "S8": map_check}


def map_rows(stage, rows):
    """Canonical rows of `stage` -> reducer wire rows. One output row per input row, in order."""
    fn = MAPPERS.get(stage)
    if fn is None:
        raise ValueError(f"no row mapper for stage {stage!r}")
    out = []
    for row in rows or []:
        try:
            out.append(fn(row))
        except Exception as e:  # defensive net: never drop a row
            fallback = fn({})
            fallback["extra_json"] = _dumps({"_raw": row, "_map_error": repr(e)})
            out.append(fallback)
    return out
