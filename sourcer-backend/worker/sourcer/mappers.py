"""Map Keenable result rows (as returned by the stage SQL) to the module's typed row inputs.

The orchestrator owns these mappings because it owns the SQL that produced the columns.
Columns that are not mapped to a typed field are kept verbatim in extra_json.
"""
import json
import re
from urllib.parse import urlparse

from .stdb import opt


def _extra(row, used):
    return json.dumps({k: v for k, v in row.items() if k not in used}, ensure_ascii=False, sort_keys=True)


def _num(v):
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    m = re.search(r"-?\d[\d,]*(?:\.\d+)?", str(v))
    return float(m.group(0).replace(",", "")) if m else None


def _str(v):
    return None if v is None else str(v)


def _list(v):
    if v is None:
        return []
    return [str(x) for x in (v if isinstance(v, list) else [v])]


def _domain(url):
    try:
        return urlparse(url).hostname.removeprefix("www.") if url else None
    except Exception:
        return None


def seed(r):
    used = {"line_id", "mpn", "qty_per_board", "description"}
    return {"line_id": r["line_id"], "mpn": r["mpn"], "qty_per_board": int(r["qty_per_board"]),
            "description": opt(r.get("description")), "extra_json": _extra(r, used)}


def prelim_p02(r):
    """p_02_s1_agg (pricing agent's S1 aggregate)."""
    used = {"line_id", "orderable_mpn", "manufacturer_auth", "package", "function", "lifecycle_auth",
            "n_pages", "median_usd_unit_price", "auth_lead_time", "lifecycle_sources"}
    return {"line_id": r["line_id"], "orderable_mpn": opt(r.get("orderable_mpn")),
            "manufacturer": opt(r.get("manufacturer_auth") or r.get("manufacturer_any")),
            "pkg": opt(r.get("package")), "func": opt(r.get("function")),
            "lifecycle": opt(r.get("lifecycle_auth") or r.get("lifecycle_any")),
            "n_pages": opt(r.get("n_pages")), "median_usd": opt(_num(r.get("median_usd_unit_price"))),
            "lead_time": opt(r.get("auth_lead_time")),
            "sources": [{"url": s.get("u") or "", "raw": opt(_str(s.get("raw"))), "quote": opt(_str(s.get("ev")))}
                        for s in (r.get("lifecycle_sources") or [])],
            "extra_json": _extra(r, used)}


def prelim_a06(r):
    """a_06_flagged_seed_v2 (identity/package facts) used as S1 for shard B."""
    used = {"line_id", "manufacturer", "function_desc"}
    pkg = " ".join(str(x) for x in (r.get("pkg_type"), r.get("pkg_code")) if x)
    return {"line_id": r["line_id"], "orderable_mpn": opt(r.get("mpn")), "manufacturer": opt(r.get("manufacturer")),
            "pkg": opt(pkg or None), "func": opt(r.get("function_desc")), "lifecycle": opt(None),
            "n_pages": opt(None), "median_usd": opt(None), "lead_time": opt(None), "sources": [],
            "extra_json": _extra(r, used)}


def _breaks_str(s):
    out = []
    for part in (s or "").split(";"):
        if "=" in part:
            q, p = part.split("=", 1)
            qn, pn = _num(q), _num(p)
            if qn is not None and pn is not None:
                out.append({"qty": qn, "price": pn})
    return out


def offer_p(r, role="original"):
    """p_04 / p_07 / p_13 (template P output with price_breaks string and evidence arrays)."""
    used = {"line_id", "search_mpn", "distributor", "offered_mpn", "url", "domain", "stock", "moq", "currency",
            "price_breaks", "lead_time", "packaging", "authorised_claim", "stock_evidence", "price_breaks_evidence"}
    auth = r.get("authorised_claim")
    return {"line_id": r["line_id"], "role": role, "candidate_mpn": r["search_mpn"],
            "distributor": opt(r.get("distributor")), "offered_mpn": opt(r.get("offered_mpn")),
            "url": opt(r.get("url")), "domain": opt(r.get("domain") or _domain(r.get("url"))),
            "stock": opt(_num(r.get("stock"))), "stock_raw": opt(_str(r.get("stock"))), "moq": opt(_num(r.get("moq"))),
            "currency": opt(r.get("currency")), "price_breaks": _breaks_str(r.get("price_breaks")),
            "lead_time": opt(_str(r.get("lead_time"))), "packaging": opt(r.get("packaging")),
            "authorised": opt(None if auth in (None, "not stated") else str(auth).lower() in ("yes", "true", "authorised", "authorized")),
            "evidence": _list(r.get("stock_evidence")) + _list(r.get("price_breaks_evidence")),
            "extra_json": _extra(r, used)}


def offer_m12(r):
    """m_12 batch10 extract pages (s_01 = rn 1..200, m_17 = rn 201..382)."""
    used = {"line_id", "mpn", "distributor", "offered_mpn", "url", "stock", "moq", "currency",
            "price_qty1", "price_qty10", "price_qty100", "rn"}
    breaks = [{"qty": float(q), "price": float(r[k])} for q, k in ((1, "price_qty1"), (10, "price_qty10"), (100, "price_qty100"))
              if r.get(k) not in (None, 0, 0.0)]
    return {"line_id": r["line_id"], "role": "original", "candidate_mpn": r["mpn"],
            "distributor": opt(r.get("distributor")), "offered_mpn": opt(r.get("offered_mpn")),
            "url": opt(r.get("url")), "domain": opt(_domain(r.get("url"))),
            "stock": opt(_num(r.get("stock"))), "stock_raw": opt(None), "moq": opt(_num(r.get("moq"))),
            "currency": opt(r.get("currency")), "price_breaks": breaks, "lead_time": opt(None),
            "packaging": opt(None), "authorised": opt(None), "evidence": [], "extra_json": _extra(r, used)}


def offer_a14(r):
    """a_14 family resolve (DigiKey listing of an alternative family) used as S6 alternative offers."""
    used = {"line_id", "family_alt", "mpn", "url", "stock", "packing", "mpn_evidence"}
    return {"line_id": r["line_id"], "role": "alternative", "candidate_mpn": r["family_alt"],
            "distributor": opt("DigiKey" if "digikey" in (r.get("url") or "") else None),
            "offered_mpn": opt(r.get("mpn")), "url": opt(r.get("url")), "domain": opt(_domain(r.get("url"))),
            "stock": opt(_num(r.get("stock"))), "stock_raw": opt(_str(r.get("stock"))), "moq": opt(None),
            "currency": opt(None), "price_breaks": [], "lead_time": opt(None), "packaging": opt(r.get("packing")),
            "authorised": opt(True if "digikey" in (r.get("url") or "") else None),
            "evidence": [e[:300] for e in _list(r.get("mpn_evidence"))[:3]], "extra_json": _extra(r, used)}


def verdict_p(r):
    """p_09 / p_12 (S4 verdict, pure SQL over offers)."""
    used = {"line_id", "mpn", "verdict", "need_qty", "total_auth_stock", "best_auth_dist", "best_auth_mpn",
            "best_auth_unit_usd", "best_auth_ext_usd", "ref_price", "price_ratio", "auth_lead_weeks_min", "n_offers"}
    return {"line_id": r["line_id"], "role": "original", "candidate_mpn": r["mpn"], "verdict": r["verdict"],
            "need_qty": opt(_num(r.get("need_qty"))), "total_auth_stock": opt(_num(r.get("total_auth_stock"))),
            "best_dist": opt(r.get("best_auth_dist")), "best_mpn": opt(r.get("best_auth_mpn")),
            "best_unit_usd": opt(_num(r.get("best_auth_unit_usd"))), "best_ext_usd": opt(_num(r.get("best_auth_ext_usd"))),
            "ref_price": opt(_num(r.get("ref_price"))), "price_ratio": opt(_num(r.get("price_ratio"))),
            "lead_weeks_min": opt(_num(r.get("auth_lead_weeks_min"))), "n_offers": opt(r.get("n_offers")),
            "extra_json": _extra(r, used)}


def verdict_a06(r):
    """a_06 carries the verdict that selected the line for the alternatives loop."""
    used = {"line_id", "mpn", "verdict", "qty_per_board"}
    return {"line_id": r["line_id"], "role": "original", "candidate_mpn": r["mpn"], "verdict": r["verdict"],
            "need_qty": opt(None), "total_auth_stock": opt(None), "best_dist": opt(None), "best_mpn": opt(None),
            "best_unit_usd": opt(None), "best_ext_usd": opt(None), "ref_price": opt(None), "price_ratio": opt(None),
            "lead_weeks_min": opt(None), "n_offers": opt(None), "extra_json": _extra(r, used)}


def alternative_a17(r):
    """a_17 alt tag v3 (paged as s_02 + s_03): candidates-shaped, role = alternative."""
    used = {"line_id", "mpn", "search_mpn", "alt_manufacturer", "drop_in", "tag_basis", "diff_class", "pkg_match",
            "alt_pkg", "orderable", "relations", "compat", "diffs", "n_pages", "n_hosts", "evidence", "urls", "rn"}
    return {"line_id": r["line_id"], "orig_mpn": r["mpn"], "alt_mpn": r["search_mpn"],
            "alt_manufacturer": opt(r.get("alt_manufacturer")), "drop_in": r.get("drop_in") or "unverified",
            "tag_basis": opt(r.get("tag_basis")), "diff_class": opt(r.get("diff_class")),
            "pkg_match": opt(r.get("pkg_match")), "alt_pkg": opt(r.get("alt_pkg")),
            "orderable": opt(r.get("orderable")), "relations": opt(r.get("relations")),
            "compat": opt(r.get("compat")), "diffs": opt(r.get("diffs")), "n_pages": opt(r.get("n_pages")),
            "n_hosts": opt(r.get("n_hosts")), "evidence": _list(r.get("evidence")), "urls": _list(r.get("urls")),
            "extra_json": _extra(r, used)}
