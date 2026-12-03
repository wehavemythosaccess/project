-- S8 refresh status per offer in picks: LEFT JOIN to the re-read refresh_raw (s8r_refresh_raw.sql)
-- on line_id and url, so offers whose fetch failed still appear. Pure SQL.
--   unreadable: no fetched row, or both fresh values NULL
--   confirmed : same stock and unit price within 1 percent (a NULL previous price counts as matching)
--   changed   : anything else
SELECT
  p.line_id,
  p.search_mpn,
  p.role,
  p.url,
  p.distributor,
  CASE
    WHEN r.url IS NULL OR (r.fresh_stock_n IS NULL AND r.fresh_unit_price IS NULL) THEN 'unreadable'
    WHEN r.fresh_stock_n IS NOT DISTINCT FROM p.prev_stock_n
     AND (
       p.prev_unit_price IS NULL
       OR abs(coalesce(TRY_CAST(r.fresh_unit_price AS DOUBLE), -1) - TRY_CAST(p.prev_unit_price AS DOUBLE)) <= 0.01 * abs(TRY_CAST(p.prev_unit_price AS DOUBLE))
     ) THEN 'confirmed'
    ELSE 'changed'
  END AS check_status,
  p.prev_stock_n,
  r.fresh_stock_n,
  p.prev_unit_price,
  r.fresh_unit_price,
  r.fresh_evidence
FROM {{picks}} AS p
LEFT JOIN (
  SELECT
    line_id,
    url,
    arg_min(TRY_CAST(fresh_stock_n AS BIGINT), TRY_CAST(fresh_unit_price AS DOUBLE) IS NULL) AS fresh_stock_n,
    arg_min(TRY_CAST(fresh_unit_price AS DOUBLE), TRY_CAST(fresh_unit_price AS DOUBLE) IS NULL) AS fresh_unit_price,
    arg_min(fresh_evidence, TRY_CAST(fresh_unit_price AS DOUBLE) IS NULL) AS fresh_evidence
  FROM {{refresh_raw}}
  GROUP BY line_id, url
) AS r
  ON r.line_id = p.line_id
 AND r.url = p.url
ORDER BY p.line_id, p.role, p.url
