-- S4 / S6V verdict per (line_id, search_mpn, role) in pure SQL over normalised offers {{offers}}.
-- For roles 'generic_match' and 'spec_match' (a generic or part chat line has up to SOURCER_MAX_GENERIC chosen part numbers under one line_id) only
-- the best part number's row is kept per line (OK, PRICE_CRAZY, NO_PRICE, UNAVAILABLE, NO_DATA in that order, then
-- the lowest extended price), so the line has one verdict; its offers of all chosen part numbers stay.
-- authorised = seller_class in ('standard', 'standard_via_aggregator'). Reference price from the seed {{seed}}
-- (ref_price_usd, NULL for some lines), else median authorised USD unit price at need, else median of all USD quotes.
-- Verdict, in this order: NO_DATA (no offer with stock or price) / UNAVAILABLE (no single authorised offer with
-- stock >= its order_qty, the quantity that would be bought for need_qty) / NO_PRICE (enough authorised stock but
-- no USD unit price; best_auth_* then point to the best authorised offer in its own currency) / PRICE_CRAZY (best
-- authorised in-stock USD unit price > 3 x ref_price) / OK. best_auth is the authorised USD offer with enough stock
-- and the lowest extended cost (order_qty x unit_price_at_need), not the lowest unit price.
WITH n AS (
  SELECT
    *,
    seller_class IN ('standard', 'standard_via_aggregator') AS authorised,
    TRY_CAST(order_qty AS DOUBLE) * TRY_CAST(unit_price_at_need AS DOUBLE) AS ext_cost,
    coalesce(order_qty, need_qty) AS buy_qty,
    list_filter(
      price_breaks_evidence,
      e -> contains(replace(e, ',', ''), CAST(unit_price_at_need AS VARCHAR))
    )[1] AS price_ev
  FROM {{offers}}
),
per_dist AS (
  SELECT
    line_id,
    search_mpn,
    role,
    dist_key,
    max(stock_n) AS stock_n
  FROM n
  WHERE authorised
  GROUP BY line_id, search_mpn, role, dist_key
),
auth_stock AS (
  SELECT
    line_id,
    search_mpn,
    role,
    sum(coalesce(stock_n, 0)) AS total_auth_stock,
    max(coalesce(stock_n, 0)) AS max_single_auth_stock,
    list(dist_key || ':' || coalesce(CAST(stock_n AS VARCHAR), '?')) AS auth_stock_by_dist
  FROM per_dist
  GROUP BY line_id, search_mpn, role
),
agg AS (
  SELECT
    line_id,
    search_mpn,
    role,
    any_value(need_qty) AS need_qty,
    count(*) AS n_offers,
    count(*) FILTER (WHERE stock_n IS NOT NULL OR unit_price_at_need IS NOT NULL) AS n_usable,
    count(*) FILTER (WHERE authorised) AS n_auth_offers,
    count(*) FILTER (WHERE authorised AND stock_n >= buy_qty) AS n_auth_enough,
    arg_min(
      {dist: dist_key, mpn: offered_mpn, unit: unit_price_at_need, order_qty: order_qty, stock: stock_n, url: url, ev: price_ev},
      ext_cost
    ) FILTER (WHERE authorised AND upper(currency) = 'USD' AND stock_n >= buy_qty AND unit_price_at_need IS NOT NULL) AS best_auth,
    -- fallback link: best authorised offer with enough stock in any currency (priced first, then largest stock)
    arg_max(
      {dist: dist_key, mpn: offered_mpn, url: url},
      CASE WHEN unit_price_at_need IS NOT NULL THEN 1 ELSE 0 END * 1000000000000 + stock_n
    ) FILTER (WHERE authorised AND stock_n >= buy_qty) AS best_auth_any,
    median(unit_price_at_need) FILTER (WHERE authorised AND upper(currency) = 'USD') AS median_auth_list_usd,
    median(unit_price_at_need) FILTER (WHERE upper(currency) = 'USD') AS median_all_usd,
    count(DISTINCT url) FILTER (WHERE upper(currency) = 'USD' AND unit_price_at_need IS NOT NULL) AS n_usd_quotes,
    min(lead_weeks) FILTER (WHERE authorised) AS auth_lead_weeks_min,
    max(lead_weeks) FILTER (WHERE authorised) AS auth_lead_weeks_max,
    max(stock_n) FILTER (WHERE NOT authorised) AS max_broker_stock,
    min(unit_price_at_need) FILTER (WHERE NOT authorised AND upper(currency) = 'USD') AS min_broker_usd,
    count(*) FILTER (WHERE currency IS NOT NULL AND upper(currency) <> 'USD') AS n_non_usd_offers,
    min(eta_earliest) FILTER (WHERE authorised) AS eta_standard_earliest,
    arg_min(url, CAST(eta_earliest AS VARCHAR) || url) FILTER (WHERE authorised AND eta_earliest IS NOT NULL) AS eta_standard_url,
    min(eta_earliest) AS eta_overall_earliest,
    arg_min(url, CAST(eta_earliest AS VARCHAR) || url) FILTER (WHERE eta_earliest IS NOT NULL) AS eta_overall_url
  FROM n
  GROUP BY line_id, search_mpn, role
),
r AS (
  SELECT line_id, TRY_CAST(ref_price_usd AS DOUBLE) AS ref_price_usd FROM {{seed}}
)
SELECT
  * EXCLUDE (vrank)
FROM (
SELECT
  *,
  row_number() OVER (
    PARTITION BY line_id, role
    ORDER BY
      CASE verdict WHEN 'OK' THEN 0 WHEN 'PRICE_CRAZY' THEN 1 WHEN 'NO_PRICE' THEN 2 WHEN 'UNAVAILABLE' THEN 3 ELSE 4 END,
      best_auth_ext_usd ASC NULLS LAST,
      n_offers DESC,
      search_mpn
  ) AS vrank
FROM (
SELECT
  a.line_id,
  a.role,
  a.search_mpn AS mpn,
  a.search_mpn,
  CASE
    WHEN a.n_usable = 0 THEN 'NO_DATA'
    WHEN a.n_auth_enough = 0 THEN 'UNAVAILABLE'
    WHEN a.best_auth.unit IS NULL THEN 'NO_PRICE'
    WHEN TRY_CAST(a.best_auth.unit AS DOUBLE) > 3 * coalesce(TRY_CAST(r.ref_price_usd AS DOUBLE), TRY_CAST(a.median_auth_list_usd AS DOUBLE), TRY_CAST(a.median_all_usd AS DOUBLE)) THEN 'PRICE_CRAZY'
    ELSE 'OK'
  END AS verdict,
  a.need_qty,
  s.total_auth_stock,
  s.max_single_auth_stock,
  s.auth_stock_by_dist,
  coalesce(a.best_auth.dist, a.best_auth_any.dist) AS best_auth_dist,
  coalesce(a.best_auth.mpn, a.best_auth_any.mpn) AS best_auth_mpn,
  a.best_auth.unit AS best_auth_unit_usd,
  a.best_auth.order_qty AS best_auth_order_qty,
  round(TRY_CAST(a.best_auth.unit AS DOUBLE) * TRY_CAST(a.best_auth.order_qty AS DOUBLE), 2) AS best_auth_ext_usd,
  coalesce(a.best_auth.url, a.best_auth_any.url) AS best_auth_url,
  a.best_auth.ev AS best_auth_price_ev,
  r.ref_price_usd AS bom_ref_price,
  coalesce(TRY_CAST(r.ref_price_usd AS DOUBLE), TRY_CAST(a.median_auth_list_usd AS DOUBLE), TRY_CAST(a.median_all_usd AS DOUBLE)) AS ref_price,
  round(TRY_CAST(a.best_auth.unit AS DOUBLE) / nullif(coalesce(TRY_CAST(r.ref_price_usd AS DOUBLE), TRY_CAST(a.median_auth_list_usd AS DOUBLE), TRY_CAST(a.median_all_usd AS DOUBLE)), 0), 2) AS price_ratio,
  a.median_auth_list_usd,
  a.median_all_usd,
  a.n_usd_quotes,
  a.auth_lead_weeks_min,
  a.auth_lead_weeks_max,
  a.max_broker_stock,
  a.min_broker_usd,
  a.n_offers,
  a.n_auth_offers,
  a.n_non_usd_offers,
  a.eta_standard_earliest,
  a.eta_overall_earliest,
  a.eta_standard_url,
  a.eta_overall_url
FROM agg AS a
LEFT JOIN auth_stock AS s ON s.line_id = a.line_id AND s.search_mpn = a.search_mpn AND s.role = a.role
LEFT JOIN r ON r.line_id = a.line_id
)
)
WHERE role NOT IN ('generic_match', 'spec_match') OR vrank = 1
ORDER BY line_id, role, search_mpn
