-- S3R raw offers per candidate (line_id, search_mpn, role, qty_per_board) of {{candidates}}.
-- Branch A: fan-out search, one row per (candidate, phrase), one WEB_SEARCH expression per row;
--           page kept only if normalised url+title contains the MPN key (dots kept, or dotless vs dotless).
--           Generic matches (role 'generic_match') are priced on LCSC only: two LCSC phrasings instead of the
--           six, and only pages on lcsc.com are kept.
-- Branch B: DigiKey two-hop (keyword URL, then up to 4 /products/detail/ links whose path contains the key).
--           Not for generic matches; a batch with nothing but generic matches runs branch A alone (S3RA).
-- Offer kept only if its offered MPN matches the key. Extracted field names avoid carried column names.
-- Delivery fields (dispatch_days ... ships_from) and date_code / condition / warranty_claim / buy_url are
-- read from the page; s3_offers_norm.sql turns them into dates.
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
        'one seller''s offer for a specific electronic component on this page, with stock or price',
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
    -- Branch A: fan-out search
    SELECT
      CAST(line_id AS BIGINT) AS line_id,
      CAST(search_mpn AS VARCHAR) AS search_mpn,
      CAST(role AS VARCHAR) AS role,
      CAST(mkey AS VARCHAR) AS mkey,
      CAST('search' AS VARCHAR) AS src,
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
          v.prefix || c.search_mpn || v.suffix AS q
        FROM {{candidates}} AS c
        CROSS JOIN (VALUES
          ('', ' price', false),
          ('', ' in stock buy', false),
          ('', ' digikey', false),
          ('', ' mouser', false),
          ('site:octopart.com ', '', false),
          ('', ' distributor inventory lead time', false),
          ('site:lcsc.com ', '', true),
          ('', ' LCSC', true)
        ) AS v(prefix, suffix, lcsc)
        WHERE v.lcsc = (c.role = 'generic_match')
      )
    )
    WHERE (contains(regexp_replace(upper(url || ' ' || coalesce(title, '')), '[^A-Z0-9.]', '', 'g'), mkey)
        OR contains(regexp_replace(upper(url || ' ' || coalesce(title, '')), '[^A-Z0-9]', '', 'g'), replace(mkey, '.', '')))
      AND (role <> 'generic_match' OR regexp_matches(url, '(?i)^https?://(www\.)?lcsc\.com/'))
    UNION ALL
    -- BRANCH-B-START
    -- Branch B: DigiKey two-hop
    SELECT
      CAST(line_id AS BIGINT) AS line_id,
      CAST(search_mpn AS VARCHAR) AS search_mpn,
      CAST(role AS VARCHAR) AS role,
      CAST(mkey AS VARCHAR) AS mkey,
      CAST('digikey_fetch' AS VARCHAR) AS src,
      CAST(url AS VARCHAR) AS url,
      CAST(content AS VARCHAR) AS content
    FROM (
      SELECT
        line_id,
        search_mpn,
        role,
        mkey,
        UNNEST(WEB_FETCH(detail_url), recursive := true)
      FROM (
        -- guard row (line_id -1): a per-row WEB_FETCH over zero rows is an error, so the input always has one
        -- row; the guard's page is dropped by the WHERE below, after the fetch and before the extraction
        SELECT
          CAST(line_id AS BIGINT) AS line_id,
          CAST(search_mpn AS VARCHAR) AS search_mpn,
          CAST(role AS VARCHAR) AS role,
          CAST(mkey AS VARCHAR) AS mkey,
          CAST(detail_url AS VARCHAR) AS detail_url
        FROM (
          SELECT
            *,
            row_number() OVER (PARTITION BY line_id, search_mpn, role ORDER BY detail_url) AS rn
          FROM (
            SELECT DISTINCT line_id, search_mpn, role, mkey, detail_url
            FROM (
              SELECT
                line_id,
                search_mpn,
                role,
                mkey,
                UNNEST(
                  CASE
                    WHEN contains(url, '/products/detail/') THEN [regexp_replace(url, '\?.*$', '')]
                    ELSE list_transform(
                      regexp_extract_all(content, '\((/en/products/detail/[^)?\s]+)', 1),
                      l -> 'https://www.digikey.com' || l
                    )
                  END
                ) AS detail_url
              FROM (
                SELECT
                  line_id,
                  search_mpn,
                  role,
                  mkey,
                  UNNEST(WEB_FETCH(kw_url), recursive := true)
                FROM (
                  SELECT
                    line_id,
                    search_mpn,
                    role,
                    regexp_replace(upper(search_mpn), '[^A-Z0-9.]', '', 'g') AS mkey,
                    'https://www.digikey.com/en/products/result?keywords=' || url_encode(search_mpn) AS kw_url
                  FROM {{candidates}}
                  WHERE role <> 'generic_match'
                )
              )
            )
            WHERE contains(regexp_replace(upper(detail_url), '[^A-Z0-9]', '', 'g'), replace(mkey, '.', ''))
          )
        )
        WHERE rn <= 4
        UNION ALL
        SELECT
          CAST(-1 AS BIGINT) AS line_id,
          CAST('' AS VARCHAR) AS search_mpn,
          CAST('' AS VARCHAR) AS role,
          CAST('' AS VARCHAR) AS mkey,
          CAST('https://example.com/' AS VARCHAR) AS detail_url
        FROM (SELECT 1 AS x FROM {{candidates}} LIMIT 1)
      )
    )
    WHERE line_id >= 0
    -- BRANCH-B-END
  )
)
WHERE contains(regexp_replace(upper(offer_mpn), '[^A-Z0-9.]', '', 'g'), mkey)
   OR replace(regexp_replace(upper(offer_mpn), '[^A-Z0-9.]', '', 'g'), '.', '') = replace(mkey, '.', '')
   OR (contains(mkey, regexp_replace(upper(offer_mpn), '[^A-Z0-9.]', '', 'g'))
       AND length(regexp_replace(upper(offer_mpn), '[^A-Z0-9.]', '', 'g')) >= length(mkey) - 2)
ORDER BY line_id, search_mpn, src, url
