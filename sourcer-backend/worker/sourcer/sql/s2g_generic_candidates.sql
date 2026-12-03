-- S2G candidates for generic BOM lines, pure SQL. Reads {{generic}} (line_id, spec, qty_per_board) and
-- {{generic_raw}} (S1G output). Output has the candidates shape of S2 / S6C, so s3_offers_raw.sql can price it:
--   line_id BIGINT, mpn = spec text, search_mpn = chosen part number, role = 'generic_match',
--   drop_in = 'unverified', qty_per_board BIGINT, maker, package (package token of the spec, NULL if none),
--   typed NULL pins, body_mm, lifecycle and lifecycle_any (the columns of S2 that a generic line has no data for),
--   plus extras: function (kind), descr, params, unit_price_usd, currency, in_stock_n, match_level, src, url,
--   n_pages, tag_basis.
-- A product is kept when it has a part number (with a digit) and its own text (descr, params, part number)
-- shows the spec's value token (or an equivalent unit form) and package token (match_level 3; 4 when also every
-- other token of the spec such as X7R, 25V, 1% appears), or one of them (1), or has no text and the page it came from contains both (2). Only products whose text names neither
-- are dropped. Rank per line: match_level, in stock first, unit price (rough USD), then part number;
-- one row per distinct part number, at most {{param:max_generic}} per line.
SELECT
  CAST(line_id AS BIGINT) AS line_id,
  CAST(spec AS VARCHAR) AS mpn,
  CAST(part_no AS VARCHAR) AS search_mpn,
  CAST('generic_match' AS VARCHAR) AS role,
  CAST('unverified' AS VARCHAR) AS drop_in,
  CAST(qty_per_board AS BIGINT) AS qty_per_board,
  CAST(maker AS VARCHAR) AS maker,
  CAST(nullif(pkg, '') AS VARCHAR) AS package,
  CAST(NULL AS INTEGER) AS pins,
  CAST(NULL AS VARCHAR) AS body_mm,
  CAST(NULL AS VARCHAR) AS lifecycle,
  CAST(NULL AS VARCHAR) AS lifecycle_any,
  CAST(kind AS VARCHAR) AS "function",
  CAST(descr AS VARCHAR) AS descr,
  CAST(params AS VARCHAR) AS params,
  CAST(price_usd AS DOUBLE) AS unit_price_usd,
  CAST(currency AS VARCHAR) AS currency,
  CAST(stock_n AS BIGINT) AS in_stock_n,
  CAST(match_level AS INTEGER) AS match_level,
  CAST(src AS VARCHAR) AS src,
  CAST(url AS VARCHAR) AS url,
  CAST(n_pages AS BIGINT) AS n_pages,
  CAST('generic spec match, level ' || match_level AS VARCHAR) AS tag_basis
FROM (
  SELECT
    *,
    row_number() OVER (
      PARTITION BY line_id
      ORDER BY match_level DESC, (coalesce(stock_n, 0) > 0) DESC, price_usd ASC NULLS LAST, stock_n DESC NULLS LAST, part_no
    ) AS rk
  FROM (
    SELECT
      *,
      row_number() OVER (
        PARTITION BY line_id, pn_key
        ORDER BY match_level DESC, (coalesce(stock_n, 0) > 0) DESC, price_usd ASC NULLS LAST, stock_n DESC NULLS LAST
      ) AS dup,
      count(DISTINCT url) OVER (PARTITION BY line_id, pn_key) AS n_pages
    FROM (
      SELECT
        *,
        CASE
          WHEN own_val AND own_pkg AND own_miss = 0 THEN 4
          WHEN own_val AND own_pkg THEN 3
          WHEN NOT own_known AND pg_val AND pg_pkg THEN 2
          WHEN own_known AND (own_val OR own_pkg) THEN 1
          ELSE 0
        END AS match_level
      FROM (
        SELECT
          g.line_id,
          g.spec,
          g.qty_per_board,
          r.part_no,
          regexp_replace(upper(r.part_no), '[^A-Z0-9.]', '', 'g') AS pn_key,
          r.maker,
          r.descr,
          r.params,
          r.kind,
          r.pkg,
          r.currency,
          r.src,
          r.url,
          r.pg_val,
          r.pg_pkg,
          try_cast(replace(regexp_extract(CAST(r.in_stock AS VARCHAR), '([0-9][0-9,]*)', 1), ',', '') AS BIGINT) AS stock_n,
          CASE WHEN try_cast(CAST(r.unit_price AS VARCHAR) AS DOUBLE) > 0
               THEN try_cast(CAST(r.unit_price AS VARCHAR) AS DOUBLE)
                    * CASE upper(CAST(r.currency AS VARCHAR))
                        WHEN 'EUR' THEN 1.1 WHEN 'GBP' THEN 1.3 WHEN 'CNY' THEN 0.14 WHEN 'RMB' THEN 0.14
                        WHEN 'JPY' THEN 0.0065 ELSE 1.0 END
          END AS price_usd,
          (r.descr IS NOT NULL OR r.params IS NOT NULL) AS own_known,
          lower(replace(replace(replace(
            coalesce(CAST(r.descr AS VARCHAR), '') || coalesce(CAST(r.params AS VARCHAR), '') || r.part_no,
            ' ', ''), 'µ', 'u'), 'μ', 'u')) AS own_txt,
          coalesce(list_bool_or(list_transform(r.val_alts, a -> contains(own_txt, a))), false) AS own_val,
          (r.pkg = '' OR contains(own_txt, r.pkg)) AS own_pkg,
          len(list_filter(
            regexp_extract_all(lower(g.spec), '(?:^|\s)(x7r|x5r|c0g|np0|y5v|[0-9]+(?:\.[0-9]+)?v|[0-9]+(?:\.[0-9]+)?%)', 1),
            t -> NOT contains(own_txt, t))) AS own_miss
        FROM {{generic}} AS g
        JOIN {{generic_raw}} AS r ON r.line_id = g.line_id
        WHERE r.part_no IS NOT NULL
          AND regexp_matches(CAST(r.part_no AS VARCHAR), '[0-9]')
          AND length(trim(CAST(r.part_no AS VARCHAR))) >= 3
      )
    )
    WHERE match_level >= 1
  )
  WHERE dup = 1
)
WHERE rk <= {{param:max_generic}}
ORDER BY line_id, rk
