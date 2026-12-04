-- S3 / S3B / S6 normalisation of raw offers {{offers_raw}} in pure SQL (no SEM_* calls).
-- Reads {{candidates}} (qty_per_board, and maker when the candidates table has it), {{transit}} (T0 table) and
-- {{param:build_qty}}. Only rows whose offered part number does not match the searched one are dropped.
-- Prices stay in the offer's own currency (column currency); flag non_usd marks other currencies.
-- Delivery: dispatch days from the page win over the table; calendar days = ceil(business days * 7 / 5);
-- transit = the table's transit + customs days for the run's destination (T0);
-- in stock: today + dispatch + transit; else a future next-incoming date with enough quantity: date + transit;
-- else factory lead weeks: today + weeks * 7 + transit. eta_latest adds 2 business days for standard sellers,
-- 5 for others. A date on Saturday or Sunday moves to Monday.
-- Buy quantity (order_qty): the line's whole need (qty_per_board * build_qty) is bought as one order line from one
-- seller. Start from the larger of the need, the MOQ (unknown: 1) and the smallest price break, rounded up to the
-- order multiple (else the full reel quantity, else 1); every larger price break, rounded up the same way and not
-- above the stock when the stock is known, is a candidate too. The candidate with the lowest extended cost
-- (quantity * unit price at that quantity) wins, on a tie the larger one. unit_price_at_need = price of the largest
-- break <= order_qty. In-stock and incoming-stock delivery compare the stock with order_qty, not the need.
-- Compact rows (the rows are stored and read back in pages): evidence lists keep their first quote cut to 160
-- characters, raw stock and price text 80, other free text 200; raw columns that mappers.py does not read
-- (offer_maker and the three other *_evidence lists) are dropped. Identical offers (same line, candidate, seller,
-- offered part number, stock, currency and unit price at need) are reduced to one, the fullest.
WITH cand AS (
  SELECT
    line_id,
    search_mpn,
    max(qty_per_board) AS qty_per_board,
    any_value(maker) AS cand_maker
  FROM {{candidates}}
  GROUP BY line_id, search_mpn
),
o AS (
  SELECT
    f.*,
    row_number() OVER () AS rid,
    c.qty_per_board * CAST({{param:build_qty}} AS BIGINT) AS need_qty,
    lower(coalesce(f.domain, '')) AS dom,
    regexp_replace(upper(f.search_mpn), '[^A-Z0-9.]', '', 'g') AS mkey,
    regexp_replace(upper(f.offered_mpn), '[^A-Z0-9.]', '', 'g') AS okey,
    CASE
      WHEN regexp_matches(lower(f.distributor), 'digi-?key') THEN 'DigiKey'
      WHEN regexp_matches(lower(f.distributor), 'mouser') THEN 'Mouser'
      WHEN regexp_matches(lower(f.distributor), '^tme\b|transfer multisort') THEN 'TME'
      WHEN regexp_matches(lower(f.distributor), 'farnell|element ?14|newark') THEN 'Farnell'
      WHEN regexp_matches(lower(f.distributor), '^arrow') THEN 'Arrow'
      WHEN regexp_matches(lower(f.distributor), '^avnet') THEN 'Avnet'
      WHEN regexp_matches(lower(f.distributor), '^rs\b|rs components|rs online') THEN 'RS'
      WHEN regexp_matches(lower(f.distributor), 'future electronics') THEN 'Future'
      WHEN regexp_matches(lower(f.distributor), 'lcsc') THEN 'LCSC'
      WHEN regexp_matches(lower(f.distributor), 'texas instruments|^ti\b') THEN 'TI direct'
      WHEN regexp_matches(lower(f.distributor), 'analog devices|^adi\b') THEN 'ADI direct'
      WHEN regexp_matches(lower(f.distributor), '^microchip') THEN 'Microchip direct'
      ELSE nullif(trim(coalesce(f.distributor, '')), '')
    END AS dist_name,
    -- maker canonical keys: first word, aliases folded
    regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
      regexp_extract(lower(coalesce(f.offer_maker, '')), '[a-z0-9]+', 0),
      '^(xilinx)$', 'amd'), '^(linear|maxim|adi)$', 'analog'), '^(atmel|microsemi)$', 'microchip'),
      '^(national|ti)$', 'texas'), '^(st|stm)$', 'stmicroelectronics'), '^(on)$', 'onsemi') AS om,
    regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
      regexp_extract(lower(coalesce(c.cand_maker, '')), '[a-z0-9]+', 0),
      '^(xilinx)$', 'amd'), '^(linear|maxim|adi)$', 'analog'), '^(atmel|microsemi)$', 'microchip'),
      '^(national|ti)$', 'texas'), '^(st|stm)$', 'stmicroelectronics'), '^(on)$', 'onsemi') AS cm
  FROM (
    SELECT * REPLACE (
      CAST(stock AS VARCHAR) AS stock,
      CAST(moq AS VARCHAR) AS moq,
      CAST(order_multiple AS VARCHAR) AS order_multiple,
      CAST(full_reel_qty AS VARCHAR) AS full_reel_qty,
      CAST(price_breaks AS VARCHAR) AS price_breaks,
      CAST(dispatch_days AS VARCHAR) AS dispatch_days,
      CAST(factory_lead_weeks AS VARCHAR) AS factory_lead_weeks,
      CAST(next_incoming_date AS VARCHAR) AS next_incoming_date,
      CAST(next_incoming_qty AS VARCHAR) AS next_incoming_qty
    )
    FROM {{offers_raw}}
  ) AS f
  JOIN cand AS c ON c.line_id = f.line_id AND c.search_mpn = f.search_mpn
  WHERE contains(regexp_replace(upper(f.offered_mpn), '[^A-Z0-9.]', '', 'g'), regexp_replace(upper(f.search_mpn), '[^A-Z0-9.]', '', 'g'))
     OR replace(regexp_replace(upper(f.offered_mpn), '[^A-Z0-9.]', '', 'g'), '.', '') = replace(regexp_replace(upper(f.search_mpn), '[^A-Z0-9.]', '', 'g'), '.', '')
     OR (contains(regexp_replace(upper(f.search_mpn), '[^A-Z0-9.]', '', 'g'), regexp_replace(upper(f.offered_mpn), '[^A-Z0-9.]', '', 'g'))
         AND length(regexp_replace(upper(f.offered_mpn), '[^A-Z0-9.]', '', 'g')) >= length(regexp_replace(upper(f.search_mpn), '[^A-Z0-9.]', '', 'g')) - 2)
),
k AS (
  SELECT
    *,
    CASE
      WHEN dist_name IS NOT NULL AND dist_name IN ('DigiKey', 'Mouser', 'TME', 'Farnell', 'Arrow', 'Avnet', 'RS', 'Future', 'LCSC', 'TI direct', 'ADI direct', 'Microchip direct')
        AND CASE dist_name
          WHEN 'DigiKey' THEN regexp_matches(dom, '(^|\.)digikey\.[a-z.]+$')
          WHEN 'Mouser' THEN regexp_matches(dom, '(^|\.)mouser\.[a-z.]+$')
          WHEN 'TME' THEN regexp_matches(dom, '(^|\.)tme\.(eu|com)$')
          WHEN 'Farnell' THEN regexp_matches(dom, '(^|\.)(farnell\.com|element14\.com|newark\.com)$')
          WHEN 'Arrow' THEN regexp_matches(dom, '(^|\.)arrow\.com$')
          WHEN 'Avnet' THEN regexp_matches(dom, '(^|\.)avnet\.com$')
          WHEN 'RS' THEN regexp_matches(dom, '(^|\.)(rs-online\.com|rs-components\.com|uk\.rs-online\.com)$')
          WHEN 'Future' THEN regexp_matches(dom, '(^|\.)futureelectronics\.com$')
          WHEN 'LCSC' THEN regexp_matches(dom, '(^|\.)lcsc\.com$')
          WHEN 'TI direct' THEN regexp_matches(dom, '(^|\.)ti\.com$')
          WHEN 'ADI direct' THEN regexp_matches(dom, '(^|\.)analog\.com$')
          WHEN 'Microchip direct' THEN regexp_matches(dom, '(^|\.)(microchip\.com|microchipdirect\.com)$')
        END THEN 'standard'
      WHEN dist_name IN ('DigiKey', 'Mouser', 'TME', 'Farnell', 'Arrow', 'Avnet', 'RS', 'Future', 'LCSC', 'TI direct', 'ADI direct', 'Microchip direct')
        AND regexp_matches(dom, '(^|\.)(octopart\.com|findchips\.com|datasheets\.com|oemsecrets\.com)$') THEN 'standard_via_aggregator'
      WHEN regexp_matches(dom, '(^|\.)(ebay|aliexpress|alibaba|amazon)\.[a-z.]+$')
        OR regexp_matches(lower(coalesce(distributor, '')), 'ebay|aliexpress|alibaba|amazon') THEN 'marketplace'
      WHEN dist_name IS NULL THEN 'unknown'
      ELSE 'broker'
    END AS seller_class,
    CASE
      WHEN regexp_matches(stock, '(?i)out of stock|no stock|not available|unavailable|^\s*0\s*$') THEN 0
      ELSE TRY_CAST(regexp_replace(regexp_extract(stock, '[0-9][0-9.,'' ]*', 0), '[^0-9]', '', 'g') AS BIGINT)
    END AS stock_n,
    list_transform(
      string_split(coalesce(price_breaks, ''), ';'),
      x -> {
        q: TRY_CAST(regexp_replace(split_part(x, '=', 1), '[^0-9]', '', 'g') AS BIGINT),
        p: TRY_CAST(
             CASE
               WHEN regexp_matches(trim(split_part(x, '=', 2)), '^[0-9]+,[0-9]+$')
                 THEN replace(trim(split_part(x, '=', 2)), ',', '.')
               ELSE regexp_replace(trim(split_part(x, '=', 2)), '[^0-9.]', '', 'g')
             END AS DOUBLE)
      }
    ) AS breaks_all,
    TRY_CAST(regexp_extract(factory_lead_weeks, '[0-9]+(\.[0-9]+)?', 0) AS DOUBLE) AS lead_weeks,
    TRY_CAST(regexp_extract(dispatch_days, '[0-9]+(\.[0-9]+)?', 0) AS DOUBLE) AS dispatch_page,
    TRY_CAST(next_incoming_date AS DATE) AS inc_date,
    TRY_CAST(regexp_replace(next_incoming_qty, '[^0-9]', '', 'g') AS BIGINT) AS inc_qty,
    -- quantities written as numbers: the first number, thousands separators dropped ("2,500" -> 2500, "1.0" -> 1)
    nullif(TRY_CAST(regexp_replace(regexp_extract(moq, '[0-9][0-9,'' ]*', 0), '[^0-9]', '', 'g') AS BIGINT), 0) AS moq_n,
    nullif(TRY_CAST(regexp_replace(regexp_extract(order_multiple, '[0-9][0-9,'' ]*', 0), '[^0-9]', '', 'g') AS BIGINT), 0) AS mult_n,
    nullif(TRY_CAST(regexp_replace(regexp_extract(full_reel_qty, '[0-9][0-9,'' ]*', 0), '[^0-9]', '', 'g') AS BIGINT), 0) AS reel_n
  FROM o
),
b AS (
  SELECT
    *,
    list_filter(breaks_all, s -> s.q IS NOT NULL AND s.q > 0 AND s.p IS NOT NULL AND s.p > 0) AS breaks,
    coalesce(dist_name, nullif(dom, '')) AS dist_key,
    seller_class IN ('standard', 'standard_via_aggregator') AS is_std,
    coalesce(mult_n, reel_n, 1) AS mult
  FROM k
),
-- smallest quantity that can be bought: need, MOQ and smallest break, rounded up to the multiple
bq AS (
  SELECT
    rid,
    CAST(ceil(greatest(need_qty, coalesce(moq_n, 1), coalesce(list_min(list_transform(breaks, s -> s.q)), 1))
              / CAST(mult AS DOUBLE)) * mult AS BIGINT) AS base_qty
  FROM b
),
-- candidate buy quantities: the base quantity and every larger break rounded up to the multiple, within stock
cq AS (
  SELECT
    b.rid,
    b.breaks,
    unnest(list_distinct(list_concat(
      [bq.base_qty],
      list_transform(
        list_filter(b.breaks, s -> s.q > bq.base_qty
          AND (b.stock_n IS NULL OR CAST(ceil(s.q / CAST(b.mult AS DOUBLE)) * b.mult AS BIGINT) <= b.stock_n)),
        s -> CAST(ceil(s.q / CAST(b.mult AS DOUBLE)) * b.mult AS BIGINT))
    ))) AS c
  FROM b
  JOIN bq ON bq.rid = b.rid
),
-- unit price at each candidate: the price of the largest break <= the quantity
cp AS (
  SELECT
    rid,
    c,
    list_last(list_transform(list_sort(list_filter(breaks, s -> s.q <= c), 'ASC'), s -> s.p)) AS u
  FROM cq
),
-- lowest extended cost wins, on a tie the larger quantity; offers without a price keep the base quantity
pick AS (
  SELECT rid, c, u
  FROM (
    SELECT *, row_number() OVER (PARTITION BY rid ORDER BY round(c * u, 6) ASC, c DESC) AS rn
    FROM cp
    WHERE u IS NOT NULL
  )
  WHERE rn = 1
),
t AS (
  -- transit row per offer: seller pattern first, then origin, then the unknown-origin row
  SELECT
    b.rid,
    min_by(
      {d: t.dispatch_days, tr: t.transit_days, cu: t.customs_days, sourced: t.sourced,
       kind: CASE WHEN t.seller_pattern IS NOT NULL THEN 'seller ' || t.seller_pattern
                  WHEN t.origin IS NOT NULL THEN 'origin ' || t.origin
                  ELSE 'unknown origin' END},
      CASE WHEN t.seller_pattern IS NOT NULL THEN 1 WHEN t.origin IS NOT NULL THEN 2 ELSE 3 END
    ) AS tr
  FROM b
  JOIN {{transit}} AS t
    ON (t.seller_pattern IS NOT NULL AND regexp_matches(lower(coalesce(b.distributor, '')), t.seller_pattern))
    OR (t.seller_pattern IS NULL AND t.origin IS NOT NULL AND t.origin = b.ships_from)
    OR (t.seller_pattern IS NULL AND t.origin IS NULL)
  GROUP BY b.rid
),
d AS (
  SELECT
    b.*,
    t.tr,
    coalesce(b.dispatch_page, t.tr.d) AS dispatch_used,
    t.tr.tr + t.tr.cu AS transit_used,
    coalesce(pick.c, bq.base_qty) AS order_qty,
    pick.u AS unit_at_buy,
    CASE
      WHEN b.stock_n >= coalesce(pick.c, bq.base_qty) THEN 'in_stock'
      WHEN b.inc_date > current_date AND coalesce(b.inc_qty, pick.c, bq.base_qty) >= coalesce(pick.c, bq.base_qty)
        THEN 'incoming_stock'
      WHEN b.lead_weeks IS NOT NULL THEN 'factory_lead_time'
      ELSE 'unknown'
    END AS eta_basis
  FROM b
  JOIN bq ON bq.rid = b.rid
  LEFT JOIN pick ON pick.rid = b.rid
  LEFT JOIN t ON t.rid = b.rid
),
e AS (
  SELECT
    *,
    CASE eta_basis
      WHEN 'in_stock' THEN current_date + CAST(ceil((dispatch_used + transit_used) * 7.0 / 5) AS INTEGER)
      WHEN 'incoming_stock' THEN inc_date + CAST(ceil(transit_used * 7.0 / 5) AS INTEGER)
      WHEN 'factory_lead_time' THEN current_date + CAST(ceil(lead_weeks * 7 + transit_used * 7.0 / 5) AS INTEGER)
    END AS eta_raw,
    CASE WHEN is_std THEN 2 ELSE 5 END AS margin_bd,
    CASE WHEN coalesce(tr.cu, 0) > 0 THEN ' incl. customs ' || CAST(tr.cu AS VARCHAR) || ' bd' ELSE '' END AS customs_txt
  FROM d
),
fin AS (
SELECT
  * EXCLUDE (rid, dom, mkey, okey, dist_name, om, cm, breaks_all, dispatch_page, inc_date, inc_qty, is_std, tr, dispatch_used, transit_used, eta_raw, margin_bd, customs_txt,
             offer_maker, dispatch_days_evidence, factory_lead_weeks_evidence, next_incoming_date_evidence,
             moq_n, mult_n, reel_n, mult, unit_at_buy)
  REPLACE (
    mult_n AS order_multiple,
    reel_n AS full_reel_qty,
    substr(stock, 1, 80) AS stock,
    substr(price_breaks, 1, 80) AS price_breaks,
    substr(supplier_pn, 1, 200) AS supplier_pn,
    substr(packaging, 1, 200) AS packaging,
    substr(date_code, 1, 200) AS date_code,
    substr(condition, 1, 200) AS condition,
    substr(warranty_claim, 1, 200) AS warranty_claim,
    list_transform(list_slice(stock_evidence, 1, 1), x -> substr(x, 1, 160)) AS stock_evidence,
    list_transform(list_slice(price_breaks_evidence, 1, 1), x -> substr(x, 1, 160)) AS price_breaks_evidence
  ),
  unit_at_buy AS unit_price_at_need,
  CASE dist_key
    WHEN 'DigiKey' THEN 'https://www.digikey.com/en/products/result?keywords=' || url_encode(search_mpn)
    WHEN 'Mouser' THEN 'https://www.mouser.com/c/?q=' || url_encode(search_mpn)
    WHEN 'LCSC' THEN 'https://www.lcsc.com/search?q=' || url_encode(search_mpn)
    WHEN 'TME' THEN 'https://www.tme.eu/en/katalog/?search=' || url_encode(search_mpn)
    WHEN 'Farnell' THEN 'https://www.farnell.com/search?st=' || url_encode(search_mpn)
    WHEN 'Arrow' THEN 'https://www.arrow.com/en/products/search?q=' || url_encode(search_mpn)
  END AS search_url,
  dispatch_used AS dispatch_days_used,
  transit_used AS transit_days_used,
  CASE
    WHEN eta_raw IS NULL THEN NULL
    ELSE eta_raw + CASE isodow(eta_raw) WHEN 6 THEN 2 WHEN 7 THEN 1 ELSE 0 END
  END AS eta_earliest,
  CASE
    WHEN eta_raw IS NULL THEN NULL
    ELSE eta_raw + CAST(ceil(margin_bd * 7.0 / 5) AS INTEGER)
         + CASE isodow(eta_raw + CAST(ceil(margin_bd * 7.0 / 5) AS INTEGER)) WHEN 6 THEN 2 WHEN 7 THEN 1 ELSE 0 END
  END AS eta_latest,
  CASE WHEN ships_from IS NULL THEN NULL
       ELSE ships_from NOT IN ('AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IE','IT','LV','LT','LU','MT','NL','PL','PT','RO','SK','SI','ES','SE')
  END AS outside_eu,
  -- short on purpose (one row per offer is stored and read back): which rule, which numbers are from the page
  CASE eta_basis
    WHEN 'in_stock' THEN
      'in stock; dispatch ' || regexp_replace(CAST(dispatch_used AS VARCHAR), '\.0$', '') || ' bd ('
      || CASE WHEN dispatch_page IS NOT NULL THEN 'page' ELSE 'table: ' || tr.kind END
      || '); transit ' || CAST(transit_used AS VARCHAR) || ' bd' || customs_txt || ' (table: ' || tr.kind
      || CASE WHEN tr.sourced THEN ', sourced' ELSE ', assumed' END || ')'
    WHEN 'incoming_stock' THEN
      'incoming stock ' || CAST(inc_date AS VARCHAR) || ' (page); transit ' || CAST(transit_used AS VARCHAR)
      || ' bd' || customs_txt || ' (table: ' || tr.kind || CASE WHEN tr.sourced THEN ', sourced' ELSE ', assumed' END || ')'
    WHEN 'factory_lead_time' THEN
      'lead time ' || regexp_replace(CAST(lead_weeks AS VARCHAR), '\.0$', '') || ' weeks (page); transit '
      || CAST(transit_used AS VARCHAR) || ' bd' || customs_txt || ' (table: ' || tr.kind
      || CASE WHEN tr.sourced THEN ', sourced' ELSE ', assumed' END || ')'
    ELSE 'no usable stock, incoming date or lead time on the page; no delivery estimate'
  END || '; latest +' || CAST(margin_bd AS VARCHAR) || ' bd (table); bd = business days; no duty or VAT' AS shipping_basis,
  list_filter(
    [
      CASE WHEN currency IS NOT NULL AND upper(currency) <> 'USD' THEN 'non_usd' END,
      CASE WHEN regexp_matches(coalesce(CAST(stock_n AS VARCHAR), ''), '^9{5,}$') OR stock_n >= 100000000 THEN 'placeholder_stock' END,
      CASE WHEN list_bool_or(list_transform(breaks_all, s -> s.q IS NOT NULL AND s.q > 0 AND s.p = 0)) THEN 'price_zero' END,
      CASE WHEN inc_date IS NOT NULL AND inc_date <= current_date THEN 'stale_incoming_date' END,
      CASE WHEN order_qty > need_qty THEN 'over_need' END,
      CASE WHEN replace(okey, '.', '') <> replace(mkey, '.', '') AND length(okey) > length(mkey) THEN 'variant_suffix' END,
      CASE WHEN om <> '' AND cm <> '' AND om <> cm THEN 'other_maker' END,
      CASE WHEN seller_class = 'standard_via_aggregator'
             AND (stock_evidence IS NULL OR len(stock_evidence) = 0 OR length(stock_evidence[1]) > 150) THEN 'aggregator_prose' END,
      CASE WHEN (stock_evidence IS NULL OR len(stock_evidence) = 0)
             AND (price_breaks_evidence IS NULL OR len(price_breaks_evidence) = 0) THEN 'no_evidence' END
    ],
    x -> x IS NOT NULL
  ) AS flags,
  -- number of filled fields, to keep the fullest of several identical offers
  len(list_filter(
    [moq, order_multiple, full_reel_qty, packaging, dispatch_days, factory_lead_weeks, next_incoming_date, next_incoming_qty, ships_from,
     date_code, condition, warranty_claim, buy_url, supplier_pn, url,
     CASE WHEN len(stock_evidence) > 0 THEN 'x' END, CASE WHEN len(price_breaks_evidence) > 0 THEN 'x' END],
    x -> x IS NOT NULL)) AS n_filled
FROM e
)
-- identical offers (same line, candidate, seller, offered part number, stock, currency and unit price at the
-- needed quantity) are one offer; the one with a supplier part number, then a URL, then most fields is kept
SELECT * EXCLUDE (dup_rank, n_filled)
FROM (
  SELECT
    *,
    row_number() OVER (
      PARTITION BY line_id, search_mpn, role, dist_key, offered_mpn, stock_n, currency, unit_price_at_need
      ORDER BY (supplier_pn IS NOT NULL) DESC, (url IS NOT NULL) DESC, n_filled DESC, url
    ) AS dup_rank
  FROM fin
)
WHERE dup_rank = 1
ORDER BY line_id, search_mpn, role, url, offered_mpn, dist_key
