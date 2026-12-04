-- S1b: aggregate S1a page rows ({{s1a}}) into one prelim row per BOM line. Pure SQL, no web.
-- Output follows the S1 contract columns (lifecycle = authoritative page first, else any; datasheet_url / product_url
-- picked by URL pattern from exact-match pages). Changes vs p_02: manufacturer sites generalised (not only ti/analog/maxim); orderable MPN prefers an exact
-- (dot-insensitive) match of the BOM key over longer listed MPNs (LM358DR must not drift to LM358DR2G);
-- manufacturer/package/pins/body taken from pages whose listed MPN matches the key exactly when any do. The key is
-- that of the search term the page was found for (BOM string or a resolved spelling, see s1a_prelim_pages.sql).
-- Lines in {{commodity}} (line_id; commodity passives, see resolve.py) get no lifecycle.
WITH p AS (
  SELECT
    line_id,
    bom_mpn,
    key,
    url,
    x.listed_mpn AS listed_mpn,
    regexp_replace(upper(x.listed_mpn), '[^A-Z0-9.]', '', 'g') AS listed_norm,
    replace(regexp_replace(upper(x.listed_mpn), '[^A-Z0-9.]', '', 'g'), '.', '') = replace(key, '.', '') AS exact,
    x.maker AS maker,
    x.package AS package,
    TRY_CAST(x.pins AS INTEGER) AS pins,
    x.body_mm AS body_mm,
    x.function AS function,
    x.lifecycle AS lifecycle_raw,
    x.lifecycle_evidence AS lifecycle_evidence,
    CASE
      -- commodity passives ({{commodity}}, resolve step): any maker's part of the same value and package replaces
      -- one, so one maker's "obsolete" page says nothing about the line
      WHEN line_id IN (SELECT line_id FROM {{commodity}}) THEN NULL
      WHEN regexp_matches(x.lifecycle, '(?i)obsolete|discontinu|end.of.life|\bEOL\b') THEN 'OBSOLETE'
      WHEN regexp_matches(x.lifecycle, '(?i)last.time|\bLTB\b') THEN 'LAST_TIME_BUY'
      WHEN regexp_matches(x.lifecycle, '(?i)NRND|not recommended|not for new design') THEN 'NRND'
      WHEN regexp_matches(x.lifecycle, '(?i)\bactive\b|in production|^\s*production\s*$') THEN 'ACTIVE'
      ELSE NULL
    END AS lifecycle,
    regexp_matches(url, '(?i)://([a-z0-9-]+\.)*(ti\.com|analog\.com|maximintegrated\.com|microchip\.com|st\.com|amd\.com|xilinx\.com|onsemi\.com|nxp\.com|infineon\.com|renesas\.com|diodes\.com|nexperia\.com|digikey\.[a-z.]+|mouser\.[a-z.]+|octopart\.com|tme\.eu|farnell\.com|newark\.com|arrow\.com|avnet\.com|rs-online\.com)/') AS authoritative,
    CASE
      WHEN regexp_matches(x.stock, '(?i)out of stock|no stock|unavailable') THEN 0
      ELSE TRY_CAST(regexp_replace(regexp_extract(x.stock, '[0-9][0-9.,'' ]*', 0), '[^0-9]', '', 'g') AS BIGINT)
    END AS stock_n,
    regexp_matches(url, '(?i)://([a-z0-9-]+\.)*(ti\.com|analog\.com|maximintegrated\.com|microchip\.com|st\.com|amd\.com|xilinx\.com|onsemi\.com|nxp\.com|infineon\.com|renesas\.com|diodes\.com|nexperia\.com)/') AS mfr_site,
    regexp_matches(url, '(?i)\.pdf($|\?)|/datasheet|/lit/ds/') AS is_datasheet,
    regexp_matches(url, '(?i)://([a-z0-9-]+\.)*(digikey\.[a-z.]+|mouser\.[a-z.]+|tme\.eu|farnell\.com|newark\.com|arrow\.com|avnet\.com|rs-online\.com)/') AS auth_dist,
    TRY_CAST(x.unit_price AS DOUBLE) AS unit_price,
    x.currency AS currency,
    x.lead_time AS lead_time
  FROM {{s1a}}
  -- pages whose extracted part number is one of the line's excluded near variants (resolve step) do not count
  WHERE NOT (excl <> '' AND list_contains(string_split(excl, '|'), regexp_replace(upper(coalesce(x.listed_mpn, '')), '[^A-Z0-9]', '', 'g')))
),
m AS (
  SELECT
    line_id,
    listed_mpn,
    bool_or(exact) AS is_exact,
    count(*) AS n,
    count(*) FILTER (WHERE authoritative) AS n_auth
  FROM p
  WHERE listed_mpn IS NOT NULL
    AND (contains(listed_norm, key) OR contains(key, listed_norm) OR exact)
    AND length(listed_norm) >= length(key) - 6
  GROUP BY line_id, listed_mpn
),
o AS (
  SELECT
    line_id,
    arg_max(listed_mpn, CAST(is_exact AS INTEGER) * 10000 + n_auth * 100 + n) AS orderable_mpn,
    list(listed_mpn || ' x' || n ORDER BY n DESC) AS listed_variants
  FROM m
  GROUP BY line_id
),
e AS (
  SELECT line_id, bool_or(exact) AS any_exact FROM p GROUP BY line_id
)
SELECT
  p.line_id,
  any_value(p.bom_mpn) AS bom_mpn,
  any_value(o.orderable_mpn) AS orderable_mpn,
  any_value(o.listed_variants) AS listed_variants,
  coalesce(mode(p.maker) FILTER (WHERE p.authoritative AND (p.exact OR NOT e.any_exact)),
           mode(p.maker) FILTER (WHERE p.exact OR NOT e.any_exact)) AS manufacturer,
  coalesce(mode(p.package) FILTER (WHERE p.authoritative AND (p.exact OR NOT e.any_exact)),
           mode(p.package) FILTER (WHERE p.exact OR NOT e.any_exact)) AS package,
  mode(p.pins) FILTER (WHERE p.pins IS NOT NULL) AS pins,
  mode(p.body_mm) FILTER (WHERE p.body_mm IS NOT NULL) AS body_mm,
  coalesce(mode(p.function) FILTER (WHERE p.authoritative), mode(p.function)) AS function,
  mode(p.lifecycle) FILTER (WHERE p.authoritative) AS lifecycle_auth,
  mode(p.lifecycle) AS lifecycle_any,
  list_distinct(list(p.lifecycle) FILTER (WHERE p.lifecycle IS NOT NULL)) AS lifecycle_seen,
  count(*) FILTER (WHERE p.lifecycle IS NOT NULL) AS n_lifecycle_pages,
  list({u: p.url, raw: p.lifecycle_raw, ev: p.lifecycle_evidence[1]}) FILTER (WHERE p.lifecycle IS NOT NULL) AS lifecycle_sources,
  coalesce(mode(p.lifecycle) FILTER (WHERE p.authoritative), mode(p.lifecycle)) AS lifecycle,
  CASE
    WHEN mode(p.lifecycle) FILTER (WHERE p.authoritative) IS NOT NULL THEN 'standard'
    WHEN mode(p.lifecycle) IS NOT NULL THEN 'any'
  END AS lifecycle_basis,
  coalesce(
    min(p.url) FILTER (WHERE p.is_datasheet AND p.mfr_site AND (p.exact OR NOT e.any_exact)),
    min(p.url) FILTER (WHERE p.is_datasheet AND (p.exact OR NOT e.any_exact))
  ) AS datasheet_url,
  coalesce(
    min(p.url) FILTER (WHERE NOT p.is_datasheet AND p.mfr_site AND (p.exact OR NOT e.any_exact)),
    min(p.url) FILTER (WHERE NOT p.is_datasheet AND p.authoritative AND (p.exact OR NOT e.any_exact))
  ) AS product_url,
  count(*) AS n_pages,
  count(*) FILTER (WHERE p.stock_n > 0) AS n_pages_in_stock,
  max(p.stock_n) FILTER (WHERE p.auth_dist) AS max_auth_dist_stock,
  max(p.stock_n) FILTER (WHERE NOT p.auth_dist) AS max_other_stock,
  median(p.unit_price) FILTER (WHERE p.currency = 'USD' AND p.unit_price > 0) AS median_usd_unit_price,
  mode(p.lead_time) FILTER (WHERE p.auth_dist) AS auth_lead_time
FROM p
JOIN e ON e.line_id = p.line_id
LEFT JOIN o ON o.line_id = p.line_id
GROUP BY p.line_id
ORDER BY p.line_id
