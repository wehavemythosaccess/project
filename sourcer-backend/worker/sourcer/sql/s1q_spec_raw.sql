-- S1Q raw product listings for spec lines: lines from the part chat of the KiCad window (issue #96), where an
-- assistant settled the requirements of one schematic part and wrote search phrases for it. DigiKey is the only
-- source (LCSC pages did not come back through Keenable for the generic path).
-- Reads {{spec}}: line_id BIGINT, spec VARCHAR (one-line summary, e.g. '10uF 0603 X5R 25V ceramic capacitor'),
-- qty_per_board BIGINT, queries VARCHAR[] (2 or 3 search phrases from the chat), words VARCHAR[] (lower-case tokens
-- without spaces that a matching product shows: value forms, package code, ratings such as x5r, 25v, 1%).
--   digikey_search : per-row WEB_SEARCH, one row per (line, phrase) with 'site:digikey.com ' in front. A page is kept
--             only when it is a DigiKey product page (/products/detail/: one product with its parameters, price breaks
--             and stock) or a product highlight page (/product-highlight/: a product family with a table of part
--             numbers, stock and price; for ICs the search returns mostly these). Duplicates across phrases and
--             languages are dropped (DigiKey product id, English first) and at most 6 pages per line go on: product
--             pages first, then those that show the most words. (DigiKey keyword URLs are not fetched: for a value and
--             a package they return category pages, see s1g_generic_raw.sql.)
-- Words are matched in the page text without spaces; a word that starts with a digit only where no digit or dot
-- comes before it ('1%' does not match '0.1%', '10k' does not match '110k').
-- Markdown link targets are stripped and only the first 8,000 characters of a page go to the extraction (product
-- pages are 1,000 to 5,000 characters; highlight pages of 12,000 timed out after 90 s on Keenable). Page count per line
-- is at most 6, so a batch stays far below the 2,000-row LLM limit. SEM_EXTRACT_ALL gives one row per listed product
-- (a product page also lists its substitutes); extracted names never equal carried columns. Carried helper columns
-- for s2q: words, hits (words found in the page text).
SELECT
  line_id,
  spec,
  qty_per_board,
  src,
  url,
  words,
  hits,
  UNNEST(
    SEM_EXTRACT_ALL(
      content,
      'one product listing (a specific orderable electronic component with its own manufacturer part number) in this page, as sold by the distributor',
      part_no := 'manufacturer part number of the listed product, exactly as written (not the distributor catalogue number)',
      maker := 'manufacturer or brand of the listed product as written',
      descr := 'the product''s own description or title as written on the page',
      params := 'key parameters of the product as written: value, package or case, ratings (voltage, current, power), tolerance, dielectric or technology, temperature range, interface, function',
      unit_price := 'unit price at the lowest quantity break listed for this product, number only without currency symbol or thousands separator',
      currency := 'currency of that price, ISO 4217 code',
      in_stock := 'quantity in stock for this product, as written',
      evidence := 'per_field'
    ),
    recursive := true
  )
FROM (
  SELECT
    line_id, spec, qty_per_board, src, url, words, hits, content,
    row_number() OVER (PARTITION BY line_id ORDER BY detail DESC, hits DESC, url) AS rn
  FROM (
    SELECT
      CAST(line_id AS BIGINT) AS line_id,
      CAST(spec AS VARCHAR) AS spec,
      CAST(qty_per_board AS BIGINT) AS qty_per_board,
      CAST('digikey_search' AS VARCHAR) AS src,
      CAST(url AS VARCHAR) AS url,
      contains(url, '/products/detail/') AS detail,
      words,
      CAST(len(list_filter(words, w -> contains(
        regexp_replace(lower(replace(replace(replace(CAST(content AS VARCHAR), ' ', ''), 'µ', 'u'), 'μ', 'u')), '(^|[^0-9.])([0-9])', '\1#\2', 'g'),
        CASE WHEN regexp_matches(w, '^[0-9]') THEN '#' || w ELSE w END))) AS BIGINT) AS hits,
      substr(regexp_replace(CAST(content AS VARCHAR), '\(https?://[^)\s]*\)', '', 'g'), 1, 8000) AS content,
      row_number() OVER (
        PARTITION BY line_id, coalesce(nullif(regexp_extract(url, '/products/detail/[^/]+/[^/]+/([0-9]+)', 1), ''), url)
        ORDER BY contains(url, '/en/') DESC, q, url
      ) AS dup
    FROM (
      SELECT
        line_id, spec, qty_per_board, words, q,
        UNNEST(WEB_SEARCH('site:digikey.com ' || q), recursive := true)
      FROM (
        SELECT line_id, spec, qty_per_board, words, UNNEST(queries) AS q
        FROM {{spec}}
      )
    )
    WHERE regexp_matches(url, '(?i)^https?://(www\.)?digikey\.[a-z.]+/.*/(products/detail|product-highlight)/')
  )
  WHERE dup = 1
)
WHERE rn <= 6
ORDER BY line_id, src, url
