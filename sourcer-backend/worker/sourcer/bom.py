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
        line = merged.get(mpn.upper())
        if line is None:
            merged[mpn.upper()] = {"mpn": mpn, "qty_per_board": qty,
                                   "description": str(desc).strip() if desc is not None else None,
                                   "ref_price_usd": price}
            continue
        line["qty_per_board"] += qty
        if line["description"] is None and desc is not None:
            line["description"] = str(desc).strip()
        if line["ref_price_usd"] is None:
            line["ref_price_usd"] = price
    if not merged:
        raise BomError(f"{path}: the BOM has no lines")
    return [{"line_id": n, **line} for n, line in enumerate(merged.values(), start=1)]
