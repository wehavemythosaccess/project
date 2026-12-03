"""Read a BOM file (.json list of objects, or .csv with a header) into line dicts."""
from __future__ import annotations

import csv
import json
import re
from pathlib import Path

_MPN = {"mpn", "part number", "part no", "manufacturer part number"}
_QTY = {"qty", "quantity"}
_DESC = {"description"}
_REF = {"ref price", "ref price usd"}
_KIND = {"kind", "type"}

# Same guess as parseBomCsv in module/src/csv.ts: is the part number cell a spec of a passive part?
_VALUE = re.compile(r"^(?:\d+(?:[.,]\d+)?\s*(?:[pnuµm]?[fh]|[kmg]?ohm|ω|[rkmgpnuµ])|\d+[rkmgpnuµ]\d*)$", re.I)
_QUALIFIER = re.compile(r"^(?:(?:0201|0402|0603|0805|1005|1206|1210|1812|2010|2512)[a-z]*|±?\d+(?:\.\d+)?%|\d+v|x7r|x5r|x7s|np0|c0g|y5v|smd|smt)$", re.I)
_PASSIVE_WORDS = re.compile(r"resistor|capacitor|inductor|\bled\b|ferrite", re.I)


def guess_kind(term: str, description: str | None) -> str:
    tokens = re.sub(r"(\d)\s+(?=[a-zµΩω])", r"\1", term.strip(), flags=re.I).split()   # "22 uF" -> "22uF"
    if tokens and _VALUE.match(tokens[0]) and all(_QUALIFIER.match(t) for t in tokens[1:]):
        return "generic"
    has_part_token = any(len(t) >= 6 and re.search("[A-Za-z]", t) and re.search("[0-9]", t)
                         for t in re.split(r"[^A-Za-z0-9]+", term))
    if description and _PASSIVE_WORDS.search(description) and not has_part_token:
        return "generic"
    return "mpn"


class BomError(Exception):
    pass


def _norm_key(key) -> str:
    return re.sub(r"[\s_\-]+", " ", str(key).strip().lower())


def _pick(record: dict, names: set[str]):
    """First non-empty value whose normalised key is in names."""
    for key, value in record.items():
        if _norm_key(key) in names and value is not None and str(value).strip() != "":
            return value
    return None


def _qty(value, where: str) -> int:
    if value is None:
        return 1
    try:
        n = int(float(str(value).strip().replace(",", "")))
    except ValueError:
        raise BomError(f"{where}: quantity {value!r} is not a number") from None
    if n < 1:
        raise BomError(f"{where}: quantity must be at least 1, got {n}")
    return n


def _price(value, where: str):
    if value is None:
        return None
    try:
        return float(re.sub(r"[^0-9.\-]", "", str(value)))
    except ValueError:
        raise BomError(f"{where}: reference price {value!r} is not a number") from None


def _records(path: Path) -> list[dict]:
    suffix = path.suffix.lower()
    if suffix == ".json":
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        if not isinstance(data, list) or not all(isinstance(x, dict) for x in data):
            raise BomError(f"{path}: JSON BOM must be a list of objects")
        return data
    if suffix == ".csv":
        text = path.read_text(encoding="utf-8-sig")
        try:
            dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t")
        except csv.Error:
            dialect = csv.excel
        return list(csv.DictReader(text.splitlines(), dialect=dialect))
    raise BomError(f"{path}: unsupported BOM format {suffix!r} (use .json or .csv)")


def read_bom(path: str | Path) -> list[dict]:
    """Lines with line_id 1..n, mpn, qty_per_board, description, ref_price_usd; equal part numbers merged."""
    path = Path(path)
    merged: dict[str, dict] = {}
    for i, rec in enumerate(_records(path), start=1):
        where = f"{path.name} entry {i}"
        mpn = _pick(rec, _MPN)
        if mpn is None:
            raise BomError(f"{where}: no part number (expected a column named mpn, part number, part no "
                           f"or manufacturer part number)")
        mpn = str(mpn).strip()
        qty = _qty(_pick(rec, _QTY), where)
        desc = _pick(rec, _DESC)
        price = _price(_pick(rec, _REF), where)
        kind = str(_pick(rec, _KIND) or "").strip().lower()
        if kind not in ("mpn", "generic"):
            kind = guess_kind(mpn, str(desc).strip() if desc is not None else None)
        line = merged.get(mpn.upper())
        if line is None:
            merged[mpn.upper()] = {"mpn": mpn, "qty_per_board": qty,
                                   "description": str(desc).strip() if desc is not None else None,
                                   "ref_price_usd": price, "kind": kind}
            continue
        line["qty_per_board"] += qty
        if line["description"] is None and desc is not None:
            line["description"] = str(desc).strip()
        if line["ref_price_usd"] is None:
            line["ref_price_usd"] = price
    if not merged:
        raise BomError(f"{path}: the BOM has no lines")
    return [{"line_id": n, **line} for n, line in enumerate(merged.values(), start=1)]
