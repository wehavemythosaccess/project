-- S6C: alternatives as a candidates table for pricing. Pure SQL. Reads {{alternatives}} (S5 output).
-- Keeps every tag; drops only alternatives that are a bare family name without an orderable part number.
-- At most 8 per line, ordered drop_in, drop_in_check, unverified, not_drop_in, then by number of pages.
-- When the original's problem is lifecycle (OBSOLETE / NRND / LAST_TIME_BUY) an alternative that is only a
-- packing or grade twin of it (same family, same end of life) is still listed but ranked after every
-- alternative from a different family.
SELECT
  CAST(line_id AS BIGINT) AS line_id,
  CAST(mpn AS VARCHAR) AS mpn,
  CAST(search_mpn AS VARCHAR) AS search_mpn,
  CAST('alternative' AS VARCHAR) AS role,
  CAST(drop_in AS VARCHAR) AS drop_in,
  CAST(qty_per_board AS BIGINT) AS qty_per_board,
  CAST(alt_manufacturer AS VARCHAR) AS maker,
  CAST(alt_pkg AS VARCHAR) AS package,
  tag_basis,
  n_pages,
  n_hosts,
  coalesce(orig_lifecycle_flag AND is_twin, false) AS same_lifecycle_family
FROM (
  SELECT
    *,
    row_number() OVER (
      PARTITION BY line_id
      ORDER BY
        coalesce(orig_lifecycle_flag AND is_twin, false),
        CASE drop_in WHEN 'drop_in' THEN 1 WHEN 'drop_in_check' THEN 2 WHEN 'unverified' THEN 3 ELSE 4 END,
        n_pages DESC,
        n_hosts DESC,
        search_mpn
    ) AS rk
  FROM {{alternatives}}
  WHERE coalesce(orderable, true)
    AND NOT coalesce(family_name_only, false)
)
WHERE rk <= 8
ORDER BY line_id, rk
