"""Stage registry and SQL template rendering.

Every stage is one SQL template in sql/ next to this module. Templates read earlier result
sets through {{name}} placeholders and scalars through {{param:name}}.
Python standard library only.
"""
import re
from dataclasses import dataclass
from pathlib import Path

SQL_DIR = Path(__file__).resolve().parent / "sql"

_PLACEHOLDER = re.compile(r"\{\{(param:)?([A-Za-z_][A-Za-z0-9_]*)\}\}")


@dataclass(frozen=True)
class Stage:
    name: str
    template: str
    reads: tuple[str, ...]          # result set ids the template reads ({{name}})
    ingest: str | None              # SpacetimeDB table the rows go to, None for intermediate stages
    order_by: str | None            # deterministic ORDER BY for paging the result, None when not fetched
    branch: str | None = None       # 'A' or 'B': the template with only that branch of its UNION ALL (see single_branch)


def _s(name, template, reads, ingest=None, order_by=None, branch=None):
    return Stage(name, template, tuple(reads), ingest, order_by, branch)


_OFFER_ORDER = "line_id, search_mpn, role, url, offered_mpn, dist_key, stock, price_breaks, supplier_pn, packaging, moq"
_VERDICT_ORDER = "line_id, role, search_mpn"

STAGES: dict[str, Stage] = {
    s.name: s
    for s in (
        _s("S0", "s0_seed.sql", ["anchor"], "bom_line", "line_id"),
        _s("S1A", "s1a_prelim_pages.sql", ["seed"]),
        _s("S1", "s1_prelim.sql", ["s1a", "commodity"], "prelim", "line_id"),
        _s("S2", "s2_candidates.sql", ["seed", "prelim"]),
        _s("S1G", "s1g_generic_raw.sql", ["generic"]),
        _s("S2G", "s2g_generic_candidates.sql", ["generic", "generic_raw"]),
        _s("S1Q", "s1q_spec_raw.sql", ["spec"]),
        _s("S2Q", "s2q_spec_candidates.sql", ["spec", "spec_raw"]),
        _s("S3R", "s3_offers_raw.sql", ["candidates"]),
        _s("S3RA", "s3_offers_raw.sql", ["candidates"], branch="A"),
        _s("S3RB", "s3_offers_raw.sql", ["candidates"], branch="B"),
        _s("S3", "s3_offers_norm.sql", ["offers_raw", "candidates", "transit"], "offer", _OFFER_ORDER),
        _s("S4", "s4_verdict.sql", ["offers", "seed"], "verdict", _VERDICT_ORDER),
        _s("S3BR", "s3b_broker_raw.sql", ["verdict", "candidates"]),
        _s("S3BRA", "s3b_broker_raw.sql", ["verdict", "candidates"], branch="A"),
        _s("S3BRB", "s3b_broker_raw.sql", ["verdict", "candidates"], branch="B"),
        _s("S3B", "s3_offers_norm.sql", ["offers_raw", "candidates", "transit"], "offer", _OFFER_ORDER),
        _s("S5S", "s5_alt_seed.sql", ["verdict", "prelim"]),
        _s("S5P", "s5_alt_pages.sql", ["alt_seed"]),
        _s("S5X", "s5_alt_extract.sql", ["alt_pages", "alt_seed"]),
        _s("S5", "s5_alt_tag.sql", ["alt_extract", "alt_seed"], "alternative", "line_id, search_mpn"),
        _s("S6C", "s6_alt_candidates.sql", ["alternatives"]),
        _s("S6R", "s3_offers_raw.sql", ["candidates"]),
        _s("S6RA", "s3_offers_raw.sql", ["candidates"], branch="A"),
        _s("S6RB", "s3_offers_raw.sql", ["candidates"], branch="B"),
        _s("S6", "s3_offers_norm.sql", ["offers_raw", "candidates", "transit"], "offer", _OFFER_ORDER),
        _s("S6V", "s4_verdict.sql", ["offers", "seed"], "verdict", _VERDICT_ORDER),
        _s("S8R", "s8r_refresh_raw.sql", ["picks"]),
        _s("S8", "s8_refresh.sql", ["picks", "refresh_raw"], "offer_check", "line_id, search_mpn, url"),
        _s("T0", "t0_transit.sql", ["anchor"]),
    )
}


def _load(template: str) -> str:
    path = SQL_DIR / template
    try:
        return path.read_text(encoding="utf-8")
    except FileNotFoundError:
        raise FileNotFoundError(f"SQL template {template} not found at {path}") from None


_BRANCH_A_ONLY = re.compile(r"\n[ \t]*UNION ALL[ \t]*\n[ \t]*-- BRANCH-B-START.*?-- BRANCH-B-END", re.S)
_BRANCH_B_ONLY = re.compile(r"-- BRANCH-A-START.*?UNION ALL[ \t]*\n(?=[ \t]*-- BRANCH-B-START)", re.S)


def single_branch(sql: str, which: str) -> str:
    """The template with only branch A or B of its UNION ALL (marked by BRANCH-x-START / BRANCH-x-END comments). The
    server runs every branch as a pass of its own and stops with "produced 0 rows" when one of them has no input, so
    a query that failed that way is run again one branch at a time, each of which may be empty."""
    out = (_BRANCH_A_ONLY if which == "A" else _BRANCH_B_ONLY).sub("", sql, count=1)
    if out == sql:
        raise ValueError(f"template has no BRANCH-{which} markers")
    return out


def template_exists(stage: str) -> bool:
    """True when the stage's template file is present (a stage whose file has not arrived is skipped)."""
    return (SQL_DIR / STAGES[stage].template).is_file()


def destination_code(value: object) -> str:
    """The run's delivery country as a safe {{param:destination}}: two letters A-Z, else DE (the module's default)."""
    code = str(value or "").strip().upper()
    return code if re.fullmatch(r"[A-Z]{2}", code) else "DE"


def _sql_param(value: object) -> str:
    if value is None:
        raise ValueError("parameter value is None")
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def render(stage: str, ids: dict[str, str], params: dict[str, object] | None = None) -> str:
    """Load the stage's template and substitute {{name}} with ids[name] and {{param:name}} with params[name]."""
    if stage not in STAGES:
        raise KeyError(f"unknown stage {stage!r}; known: {', '.join(STAGES)}")
    st = STAGES[stage]
    params = params or {}
    sql = _load(st.template)
    if st.branch:
        sql = single_branch(sql, st.branch)

    def sub(m: re.Match) -> str:
        is_param, name = m.group(1), m.group(2)
        if is_param:
            if name not in params:
                raise KeyError(f"stage {stage} ({st.template}): missing parameter {name!r} for {{{{param:{name}}}}}")
            return _sql_param(params[name])
        if name not in ids or not ids[name]:
            raise KeyError(f"stage {stage} ({st.template}): missing result set id {name!r} for {{{{{name}}}}}")
        return str(ids[name])

    out = _PLACEHOLDER.sub(sub, sql)
    leftover = _PLACEHOLDER.sub("", sql)  # template text that is not a valid placeholder
    if "{{" in leftover:
        i = leftover.index("{{")
        raise ValueError(f"stage {stage} ({st.template}): unresolved '{{{{' near {leftover[i:i + 40]!r}")
    return out


def _lit_str(v: object) -> str:
    if v is None:
        return "CAST(NULL AS VARCHAR)"
    return "'" + str(v).replace("'", "''") + "'"


def _lit_num(v: object, kind: str) -> str:
    if v is None or v == "":
        return "CAST(NULL AS DOUBLE)" if kind == "double" else "CAST(NULL AS BIGINT)"
    return repr(float(v)) if kind == "double" else str(int(v))


def seed_values(lines: list[dict]) -> str:
    """VALUES body for S0: (line_id, mpn, qty_per_board, description, ref_price_usd, kind) per line."""
    rows = []
    for ln in lines:
        rows.append(
            "({}, {}, {}, {}, {}, {})".format(
                _lit_num(ln["line_id"], "int"),
                _lit_str(ln["mpn"]),
                _lit_num(ln.get("qty_per_board", 1), "int"),
                _lit_str(ln.get("description")),
                _lit_num(ln.get("ref_price_usd"), "double"),
                _lit_str("generic" if ln.get("kind") == "generic" else "mpn"),
            )
        )
    if not rows:
        raise ValueError("seed_values: no lines")
    return ",\n  ".join(rows)
