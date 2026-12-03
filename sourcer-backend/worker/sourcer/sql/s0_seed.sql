-- S0 seed: the BOM lines as a result set. VALUES cross-joined with one row of an existing result set,
-- because a query must read FROM a result set.
-- Reads the anchor result set and the parameter values (the VALUES body built by stages.seed_values():
-- line_id, mpn, qty_per_board, description, ref_price_usd, kind per row).
SELECT
  CAST(b.line_id AS BIGINT) AS line_id,
  CAST(b.mpn AS VARCHAR) AS mpn,
  CAST(b.qty_per_board AS BIGINT) AS qty_per_board,
  CAST(b.description AS VARCHAR) AS description,
  CAST(b.ref_price_usd AS DOUBLE) AS ref_price_usd,
  CAST(b.kind AS VARCHAR) AS kind
FROM (VALUES
  {{param:values}}
) AS b(line_id, mpn, qty_per_board, description, ref_price_usd, kind)
CROSS JOIN (SELECT 1 AS x FROM {{anchor}} LIMIT 1) AS one
ORDER BY b.line_id
