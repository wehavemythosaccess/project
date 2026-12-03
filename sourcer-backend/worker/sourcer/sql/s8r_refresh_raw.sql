-- S8R re-read of each offer in {{picks}} (line_id, search_mpn, role, url, distributor, prev_stock_n,
-- prev_unit_price): per-row WEB_FETCH of the offer url, then SEM_EXTRACT of stock and price at quantity 1.
-- Step A of the refresh; s8_refresh.sql (pure SQL) joins this back to {{picks}} so failed fetches still appear.
-- SEM_EXTRACT sits in a FROM subquery over the fetch, never in a join.
SELECT
  line_id,
  search_mpn,
  role,
  url,
  distributor,
  o.part AS page_part,
  TRY_CAST(regexp_replace(CAST(o.stock AS VARCHAR), '[^0-9]', '', 'g') AS BIGINT) AS fresh_stock_n,
  TRY_CAST(regexp_replace(CAST(o.unit_price AS VARCHAR), '[^0-9.]', '', 'g') AS DOUBLE) AS fresh_unit_price,
  o.currency AS fresh_currency,
  list_filter(
    [
      CASE WHEN o.stock_evidence IS NOT NULL THEN 'stock: ' || CAST(o.stock_evidence AS VARCHAR) END,
      CASE WHEN o.unit_price_evidence IS NOT NULL THEN 'price: ' || CAST(o.unit_price_evidence AS VARCHAR) END
    ],
    x -> x IS NOT NULL
  ) AS fresh_evidence
FROM (
  SELECT
    line_id,
    search_mpn,
    role,
    req_url AS url,
    distributor,
    SEM_EXTRACT(
      content,
      'the offer for the main electronic component on this product page',
      part := 'manufacturer part number of the product, as written',
      stock := 'quantity currently in stock, digits only',
      unit_price := 'unit price at quantity 1, number only, without currency symbol',
      currency := 'currency of that unit price, ISO 4217 code',
      evidence := 'per_field'
    ) AS o
  FROM (
    SELECT
      line_id,
      search_mpn,
      role,
      req_url,
      distributor,
      UNNEST(WEB_FETCH(req_url), recursive := true)
    FROM (
      SELECT
        line_id,
        search_mpn,
        role,
        url AS req_url,
        distributor
      FROM {{picks}}
    )
  )
)
ORDER BY line_id, url
