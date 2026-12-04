-- S5S: lines that need alternatives, with the facts of the original part. Pure SQL, no web, no LLM.
-- Reads {{verdict}} (S4: one row per line and role, verdict, need_qty), {{prelim}} (S1: manufacturer, package,
-- pins, body_mm, function, lifecycle) and {{param:build_qty}} (qty_per_board = need_qty / build_qty).
-- A line is flagged when its verdict is not OK (UNAVAILABLE, PRICE_CRAZY, NO_PRICE, NO_DATA) or when its
-- lifecycle in the prelim is NRND, LAST_TIME_BUY or OBSOLETE; flag_reason says which.
-- {{param:alt_scope}}: 'flagged' (a run: only flagged lines) or 'all' (alternatives on request: every original
-- line in the inputs; flag_reason is 'requested' for a line that is not flagged).
-- family_base: the part number without packing, package and grade suffixes, derived without maker lists:
--   cut the part number at the first '-', '/', space or comma, then keep the prefix up to and including the first
--   digit run of three or more digits (LM358DR -> LM358, TPS3703A7330DSERQ1 -> TPS3703, STM32F103C8T6 ->
--   STM32F103, 74HC595D -> 74HC595); a number without such a run stays whole (XC7A35T-1CSG324C -> XC7A35T).
--   It is a prefix of every variant of the family, so it is also a loose "page mentions the family" test.
SELECT
  line_id,
  mpn,
  family_base,
  manufacturer,
  function_desc,
  lifecycle,
  verdict,
  flag_reason,
  pkg_type,
  CAST(NULL AS VARCHAR) AS pkg_code,
  pin_count,
  greatest(body_a, body_b) AS body_l_mm,
  least(body_a, body_b) AS body_w_mm,
  qty_per_board
FROM (
  SELECT
    *,
    coalesce(
      nullif(regexp_extract(head, '^[A-Z]*(?:[0-9]{1,2}[A-Z]+)*[0-9]{3,}', 0), ''),
      head
    ) AS family_base
  FROM (
    SELECT
      CAST(v.line_id AS BIGINT) AS line_id,
      CAST(coalesce(p.bom_mpn, v.mpn) AS VARCHAR) AS mpn,
      regexp_extract(upper(coalesce(p.bom_mpn, v.mpn)), '^[A-Z0-9.]+', 0) AS head,
      CAST(p.manufacturer AS VARCHAR) AS manufacturer,
      CAST(p."function" AS VARCHAR) AS function_desc,
      CAST(p.lifecycle AS VARCHAR) AS lifecycle,
      CAST(v.verdict AS VARCHAR) AS verdict,
      CAST(coalesce(nullif(concat_ws(', ',
        CASE WHEN v.verdict <> 'OK' THEN 'verdict ' || v.verdict END,
        CASE WHEN p.lifecycle IN ('NRND', 'LAST_TIME_BUY', 'OBSOLETE') THEN 'lifecycle ' || p.lifecycle END
      ), ''), 'requested') AS VARCHAR) AS flag_reason,
      CAST(p.package AS VARCHAR) AS pkg_type,
      TRY_CAST(p.pins AS INTEGER) AS pin_count,
      TRY_CAST(regexp_extract_all(CAST(p.body_mm AS VARCHAR), '[0-9]+(?:\.[0-9]+)?')[1] AS DOUBLE) AS body_a,
      TRY_CAST(regexp_extract_all(CAST(p.body_mm AS VARCHAR), '[0-9]+(?:\.[0-9]+)?')[2] AS DOUBLE) AS body_b,
      CAST(greatest(1, round(v.need_qty / nullif({{param:build_qty}}, 0))) AS BIGINT) AS qty_per_board
    FROM {{verdict}} AS v
    JOIN {{prelim}} AS p
      ON p.line_id = v.line_id
    WHERE ('{{param:alt_scope}}' = 'all' OR v.verdict <> 'OK' OR p.lifecycle IN ('NRND', 'LAST_TIME_BUY', 'OBSOLETE'))
      AND coalesce(v.role, 'original') = 'original'
  )
)
ORDER BY line_id
