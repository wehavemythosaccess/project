-- S3BR broker and marketplace offers for the originals (role 'original'; generic matches are LCSC only) of
-- {{candidates}} whose line has a verdict of
-- UNAVAILABLE, NO_PRICE or NO_DATA in {{verdict}}. Output columns are those of s3_offers_raw.sql, so
-- s3_offers_norm.sql reads both.
-- Branch A (src 'broker_search'): one WEB_SEARCH row per (line, phrase); page kept only if the normalised
--   url+title contains the MPN key (dots kept, or dotless vs dotless).
-- Branch B (src 'aggregator_fetch'): one WEB_FETCH row per (line, url). Fetched search-result pages
--   (is_search) are kept as they are; fetched product pages need the MPN key in url, title or content.
--   URL patterns are the ones that returned readable pages with stock or price text on the live service.
-- Offer kept unless its offered MPN is a different part (same matching rule as s3_offers_raw.sql).
SELECT
  line_id,
  search_mpn,
  role,
  src,
  url,
  regexp_extract(url, '://(www\.)?([^/]+)', 2) AS domain,
  seller AS distributor,
  offer_mpn AS offered_mpn,
  supplier_pn,
  offer_maker,
  stock,
  moq,
  order_multiple,
  full_reel_qty,
  price_breaks,
  currency,
  packaging,
  dispatch_days,
  factory_lead_weeks,
  next_incoming_date,
  next_incoming_qty,
  ships_from,
  date_code,
  condition,
  warranty_claim,
  buy_url,
  stock_evidence,
  price_breaks_evidence,
  dispatch_days_evidence,
  factory_lead_weeks_evidence,
  next_incoming_date_evidence
FROM (
  SELECT
    line_id,
    search_mpn,
    role,
    mkey,
    src,
    url,
    UNNEST(
      SEM_EXTRACT_ALL(
        content,
        'one seller''s offer for a specific electronic component on this page, with stock, price, lead time or a quote request',
        seller := 'name of the company selling this offer (the distributor or reseller, not the manufacturer, and not the website when it only lists other sellers)',
        offer_mpn := 'manufacturer part number of the offered item, exactly as written',
        offer_maker := 'manufacturer of the offered item as written',
        supplier_pn := 'the seller''s own order code, SKU or catalogue number for this offer, exactly as written (for example a DigiKey 296-50396-1-ND or a Mouser 595-ABC123 number); not the manufacturer part number; NULL if the page shows none',
        stock := 'quantity in stock for this offer, as written',
        moq := 'smallest quantity this seller accepts for this offer (minimum order quantity), number only; 1 if the page states no minimum',
        order_multiple := 'the seller sells this offer only in multiples of this quantity (for example a full reel, tray or tube, or "multiples of 10"), number only; NULL if the page states no multiple',
        full_reel_qty := 'pieces on one full reel when this offer is sold only as full reels (tape and reel, not cut tape or a custom reel), number only; NULL otherwise',
        price_breaks := 'every quantity break and its unit price for this offer, written as qty=price pairs separated by semicolons, where qty is the smallest quantity that price applies to; plain numbers without currency symbols or thousands separators',
        currency := 'currency of the prices, ISO 4217 code',
        packaging := 'packaging of this offer (reel, cut tape, tray, tube) as written',
        dispatch_days := 'business days until an in-stock order leaves the seller warehouse, number only; 0 for same-day shipping',
        factory_lead_weeks := 'manufacturer or factory lead time for quantities not in stock, in weeks, number only',
        next_incoming_date := 'date the next incoming or on-order stock is expected at the seller, YYYY-MM-DD',
        next_incoming_qty := 'quantity of that next incoming or on-order stock, number only',
        ships_from := 'country the seller ships from, ISO 3166 alpha-2 code',
        date_code := 'date code or lot code of the offered stock, as written',
        condition := 'condition of the offered item as the seller states it (new, new original, used, refurbished, surplus), as written',
        warranty_claim := 'warranty, guarantee or return terms the seller states for this offer, as written',
        buy_url := 'URL of the link on the page to buy or request a quote for this specific offer, as written',
        evidence := 'per_field'
      ),
      recursive := true
    )
  FROM (
    -- BRANCH-A-START
    -- Branch A: broker search, one row per (line, phrase)
    SELECT
      CAST(line_id AS BIGINT) AS line_id,
      CAST(search_mpn AS VARCHAR) AS search_mpn,
      CAST(role AS VARCHAR) AS role,
      CAST(mkey AS VARCHAR) AS mkey,
      CAST('broker_search' AS VARCHAR) AS src,
      CAST(url AS VARCHAR) AS url,
      CAST(content AS VARCHAR) AS content
    FROM (
      SELECT
        line_id,
        search_mpn,
        role,
        mkey,
        UNNEST(WEB_SEARCH(q), recursive := true)
      FROM (
        SELECT
          c.line_id,
          c.search_mpn,
          c.role,
          regexp_replace(upper(c.search_mpn), '[^A-Z0-9.]', '', 'g') AS mkey,
          c.search_mpn || v.suffix AS q
        FROM (
          SELECT DISTINCT line_id, search_mpn, role
          FROM {{candidates}}
          WHERE role = 'original'
            AND line_id IN (
              SELECT line_id
              FROM {{verdict}}
              WHERE verdict IN ('UNAVAILABLE', 'NO_PRICE', 'NO_DATA')
            )
        ) AS c
        CROSS JOIN (VALUES
          (' price'),
          (' broker'),
          (' RFQ quote'),
          (' Shenzhen chip supplier'),
          (' 现货 价格')
        ) AS v(suffix)
      )
    )
    WHERE contains(regexp_replace(upper(url || ' ' || coalesce(title, '')), '[^A-Z0-9.]', '', 'g'), mkey)
       OR contains(regexp_replace(upper(url || ' ' || coalesce(title, '')), '[^A-Z0-9]', '', 'g'), replace(mkey, '.', ''))
    UNION ALL
    -- BRANCH-B-START
    -- Branch B: constructed aggregator and broker URLs, one row per (line, url)
    SELECT
      CAST(line_id AS BIGINT) AS line_id,
      CAST(search_mpn AS VARCHAR) AS search_mpn,
      CAST(role AS VARCHAR) AS role,
      CAST(mkey AS VARCHAR) AS mkey,
      CAST('aggregator_fetch' AS VARCHAR) AS src,
      CAST(url AS VARCHAR) AS url,
      CAST(content AS VARCHAR) AS content
    FROM (
      SELECT
        line_id,
        search_mpn,
        role,
        mkey,
        is_search,
        UNNEST(WEB_FETCH(req_url), recursive := true)
      FROM (
        SELECT
          c.line_id,
          c.search_mpn,
          c.role,
          regexp_replace(upper(c.search_mpn), '[^A-Z0-9.]', '', 'g') AS mkey,
          p.is_search,
          replace(replace(p.tpl, '{M}', url_encode(c.search_mpn)), '{m}', url_encode(lower(c.search_mpn))) AS req_url
        FROM (
          SELECT DISTINCT line_id, search_mpn, role
          FROM {{candidates}}
          WHERE role = 'original'
            AND line_id IN (
              SELECT line_id
              FROM {{verdict}}
              WHERE verdict IN ('UNAVAILABLE', 'NO_PRICE', 'NO_DATA')
            )
        ) AS c
        CROSS JOIN (VALUES
          (true, 'https://www.findchips.com/search/{M}'),
          (true, 'https://octopart.com/search?q={M}'),
          (true, 'https://search.ickey.cn/?keyword={M}'),
          (true, 'https://so.szlcsc.com/global.html?k={M}'),
          (true, 'https://www.aliexpress.com/w/wholesale-{M}.html'),
          (true, 'https://www.win-source.net/search?q={M}'),
          (true, 'https://www.773grp.com/search?q={M}'),
          (false, 'https://www.avaq.com/chip/{m}'),
          (false, 'https://www.lisleapex.com.tw/product-{m}'),
          (false, 'https://www.micro-semiconductor.com/products/{M}'),
          (false, 'https://www.heisener.tw/ProductDetail/{M}'),
          (false, 'https://ti-adi.com/en/part/{m}'),
          (false, 'https://www.ic.vip/{m}'),
          (false, 'https://www.eiyu.com/product/{m}'),
          (false, 'https://yeehing-ic.com/products/{m}'),
          (false, 'https://www.veswin.com/product-{m}.html')
        ) AS p(is_search, tpl)
      )
    )
    WHERE content IS NOT NULL
      AND (
        is_search
        OR contains(regexp_replace(upper(url || ' ' || coalesce(title, '')), '[^A-Z0-9.]', '', 'g'), mkey)
        OR contains(regexp_replace(upper(url || ' ' || coalesce(title, '')), '[^A-Z0-9]', '', 'g'), replace(mkey, '.', ''))
        OR contains(regexp_replace(upper(content), '[^A-Z0-9.]', '', 'g'), mkey)
      )
    -- BRANCH-B-END
  )
)
WHERE contains(regexp_replace(upper(offer_mpn), '[^A-Z0-9.]', '', 'g'), mkey)
   OR replace(regexp_replace(upper(offer_mpn), '[^A-Z0-9.]', '', 'g'), '.', '') = replace(mkey, '.', '')
   OR (contains(mkey, regexp_replace(upper(offer_mpn), '[^A-Z0-9.]', '', 'g'))
       AND length(regexp_replace(upper(offer_mpn), '[^A-Z0-9.]', '', 'g')) >= length(mkey) - 2)
ORDER BY line_id, search_mpn, src, url
