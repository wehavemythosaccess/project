-- S2 candidates: uniform table (line_id, mpn, search_mpn, role, drop_in, maker, ...) from prelim {{prelim}}
-- and seed {{seed}}. role = 'original'. maker and the other identity columns
-- are extras for the reader; pricing does not depend on them.
SELECT
  CAST(s.line_id AS BIGINT) AS line_id,
  CAST(s.mpn AS VARCHAR) AS mpn,
  CAST(coalesce(p.orderable_mpn, s.mpn) AS VARCHAR) AS search_mpn,
  CAST('original' AS VARCHAR) AS role,
  CAST(NULL AS VARCHAR) AS drop_in,
  CAST(s.qty_per_board AS BIGINT) AS qty_per_board,
  CAST(p.manufacturer AS VARCHAR) AS maker,
  CAST(p.package AS VARCHAR) AS package,
  CAST(p.pins AS INTEGER) AS pins,
  CAST(p.body_mm AS VARCHAR) AS body_mm,
  CAST(p.function AS VARCHAR) AS function,
  CAST(coalesce(p.lifecycle_auth, 'UNKNOWN') AS VARCHAR) AS lifecycle,
  CAST(p.lifecycle_any AS VARCHAR) AS lifecycle_any
FROM {{seed}} AS s
LEFT JOIN {{prelim}} AS p ON p.line_id = s.line_id
ORDER BY s.line_id
