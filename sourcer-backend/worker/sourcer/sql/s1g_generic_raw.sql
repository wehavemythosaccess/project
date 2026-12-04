-- S1G raw product listings for generic BOM lines (no manufacturer part number, only a value and a package).
-- Reads {{generic}}: line_id BIGINT, spec VARCHAR (for example '100nF 0402 X7R 16V capacitor'), qty_per_board BIGINT,
-- ctype VARCHAR (component type from the resolve step, '' when unknown: kind is then guessed from the spec),
-- raw VARCHAR (the BOM text when the resolve step replaced it by spec, else '').
-- LCSC is the only source (src column):
--   search  : per-row WEB_SEARCH, one row per (line, phrase), 3 LCSC phrasings. A page is kept only when it is
--             on lcsc.com and its text contains the spec's value token (or an equivalent unit form) and the
--             package token; at most 3 pages per line, product pages with prices first.
--   szlcsc_fetch : one constructed search URL per line (two when the resolve step replaced the BOM text: one for
--             the canonical spec, one for the BOM text in raw, since szlcsc reads codes such as 4k3 itself),
--             one WEB_FETCH expression per row. Markdown link targets are stripped and only the first 6,000 characters
--             of a fetched page go to the extraction (the szlcsc result table is 40,000 characters
--             of mostly link URLs and timed out at 16,000 and 14,000 characters; 6,000 is the retry).
--             DigiKey keyword URLs were tried and dropped: for a value and package they return category pages.
-- Page count per line is at most 3 + 2 = 5, so a batch of 15 lines stays far below the 2,000-row LLM limit.
-- SEM_EXTRACT_ALL then gives one row per listed product. Extracted names never equal carried columns.
-- Carried helper columns for s2g: kind, pkg, val_alts (value token and equivalent unit forms, lower case,
-- no spaces), pg_val / pg_pkg (page text contains the value / package token).
SELECT
  line_id,
  spec,
  qty_per_board,
  src,
  url,
  kind,
  pkg,
  val_alts,
  pg_val,
  pg_pkg,
  UNNEST(
    SEM_EXTRACT_ALL(
      content,
      'one product listing (a specific orderable electronic component with its own manufacturer part number) in this page, as sold by a distributor or shown in a search result table',
      part_no := 'manufacturer part number of the listed product, exactly as written (not the distributor catalogue number)',
      maker := 'manufacturer or brand of the listed product as written',
      descr := 'the product''s own description or title as written on the page',
      params := 'key parameters of the product as written: value (capacitance, resistance or inductance), package or size, tolerance, voltage or power or current rating, dielectric, colour',
      unit_price := 'unit price at the lowest quantity break listed for this product, number only without currency symbol or thousands separator',
      currency := 'currency of that price, ISO 4217 code',
      in_stock := 'quantity in stock for this product, as written',
      evidence := 'per_field'
    ),
    recursive := true
  )
FROM (
  SELECT
    line_id, spec, qty_per_board, src, url, kind, pkg, val_alts, content,
    CAST(list_bool_or(list_transform(val_alts, a -> contains(lower(replace(replace(replace(content, ' ', ''), 'µ', 'u'), 'μ', 'u')), a))) AS BOOLEAN) AS pg_val,
    CAST(pkg = '' OR contains(content, pkg) AS BOOLEAN) AS pg_pkg
  FROM (
    -- Branch A: fan-out search, 3 phrases per line, top 3 matching pages per line
    SELECT
      CAST(line_id AS BIGINT) AS line_id, CAST(spec AS VARCHAR) AS spec, CAST(qty_per_board AS BIGINT) AS qty_per_board,
      CAST(src AS VARCHAR) AS src, CAST(url AS VARCHAR) AS url, CAST(kind AS VARCHAR) AS kind,
      CAST(pkg AS VARCHAR) AS pkg, val_alts, CAST(content AS VARCHAR) AS content
    FROM (
      SELECT
        *,
        row_number() OVER (PARTITION BY line_id ORDER BY pref DESC, url) AS rn
      FROM (
        SELECT
          line_id, spec, qty_per_board, kind, pkg, val_alts,
          CAST('search' AS VARCHAR) AS src,
          url,
          content,
          CASE WHEN contains(url, '/product-detail/') THEN 2 ELSE 0 END
          + CASE WHEN regexp_matches(content, '(?i)in stock|\$ ?[0-9]|US\$|¥|库存') THEN 1 ELSE 0 END AS pref,
          list_bool_or(list_transform(val_alts, a -> contains(lower(replace(replace(replace(content, ' ', ''), 'µ', 'u'), 'μ', 'u')), a)))
            AND (pkg = '' OR contains(content, pkg))
            AND regexp_matches(url, '(?i)^https?://(www\.)?lcsc\.com/') AS keep
        FROM (
          SELECT
            line_id, spec, qty_per_board, kind, pkg, val_alts,
            UNNEST(WEB_SEARCH(q), recursive := true)
          FROM (
            SELECT
              g.line_id, g.spec, g.qty_per_board, g.kind, g.pkg, g.val_alts,
              p.prefix || g.spec || p.suffix AS q
            FROM (
        SELECT
          line_id, spec, qty_per_board,
          coalesce(regexp_extract(spec, '\b(\d{4,5})\b', 1), '') AS pkg,
          coalesce(
            nullif(regexp_extract(replace(replace(lower(spec), 'µ', 'u'), 'μ', 'u'), '(\d+(?:\.\d+)?\s?(?:[pnu]f|[pnum]h|[kmg]?ohm|[kmg]?Ω|[kmg]\b|r\b))', 1), ''),
            nullif(regexp_extract(lower(spec), '(red|green|blue|yellow|white|orange|amber|pink|purple|cyan)', 1), ''),
            '') AS val0,
          replace(replace(replace(val0, ' ', ''), 'ohm', ''), 'Ω', '') AS val,
          try_cast(regexp_extract(val, '^([0-9.]+)', 1) AS DOUBLE) AS num,
          regexp_extract(val, '([pnu]f)$', 1) AS uni,
          num * CASE uni WHEN 'pf' THEN 1.0 WHEN 'nf' THEN 1e3 ELSE 1e6 END AS pf,
          CASE
            WHEN val = '' THEN ['']
            WHEN uni <> '' THEN [
              val,
              regexp_replace(CAST(round(pf / 1e3, 6) AS VARCHAR), '\.0$', '') || 'nf',
              regexp_replace(CAST(round(pf / 1e6, 6) AS VARCHAR), '\.0$', '') || 'uf',
              regexp_replace(CAST(round(pf, 3) AS VARCHAR), '\.0$', '') || 'pf'
            ]
            ELSE [val]
          END AS val_alts,
          coalesce(nullif(ctype, ''), CASE
            WHEN regexp_matches(lower(spec), 'led|diode') THEN 'LED'
            WHEN regexp_matches(lower(spec), 'capacitor|[0-9.]\s?[pnuµμ]f') THEN 'capacitor'
            WHEN regexp_matches(lower(spec), 'inductor|[0-9.]\s?[nuµμm]h') THEN 'inductor'
            ELSE 'resistor'
          END) AS kind
        FROM {{generic}}
      ) AS g
            CROSS JOIN (VALUES
              ('site:lcsc.com ', ''),
              ('site:lcsc.com ', ' in stock'),
              ('', ' LCSC')
            ) AS p(prefix, suffix)
          )
        )
      )
      WHERE keep
    )
    WHERE rn <= 3
    UNION ALL
    -- Branch B: constructed distributor search URLs, one WEB_FETCH expression per row
    SELECT
      CAST(line_id AS BIGINT) AS line_id, CAST(spec AS VARCHAR) AS spec, CAST(qty_per_board AS BIGINT) AS qty_per_board,
      CAST(src AS VARCHAR) AS src, CAST(url AS VARCHAR) AS url, CAST(kind AS VARCHAR) AS kind,
      CAST(pkg AS VARCHAR) AS pkg, val_alts, substr(regexp_replace(CAST(content AS VARCHAR), '\(https?://[^)\s]*\)', '', 'g'), 1, 6000) AS content
    FROM (
      SELECT
        line_id, spec, qty_per_board, src, kind, pkg, val_alts,
        UNNEST(WEB_FETCH(u), recursive := true)
      FROM (
        SELECT
          g.line_id, g.spec, g.qty_per_board, g.kind, g.pkg, g.val_alts,
          v.src,
          v.pre || url_encode(trim(regexp_replace(CASE w.n WHEN 1 THEN g.spec ELSE g.raw END,
                                                 '(?i)\b(resistor|capacitor|inductor|chip|smd)\b', '', 'g'))) AS u
        FROM (
        SELECT
          line_id, spec, qty_per_board, raw,
          coalesce(regexp_extract(spec, '\b(\d{4,5})\b', 1), '') AS pkg,
          coalesce(
            nullif(regexp_extract(replace(replace(lower(spec), 'µ', 'u'), 'μ', 'u'), '(\d+(?:\.\d+)?\s?(?:[pnu]f|[pnum]h|[kmg]?ohm|[kmg]?Ω|[kmg]\b|r\b))', 1), ''),
            nullif(regexp_extract(lower(spec), '(red|green|blue|yellow|white|orange|amber|pink|purple|cyan)', 1), ''),
            '') AS val0,
          replace(replace(replace(val0, ' ', ''), 'ohm', ''), 'Ω', '') AS val,
          try_cast(regexp_extract(val, '^([0-9.]+)', 1) AS DOUBLE) AS num,
          regexp_extract(val, '([pnu]f)$', 1) AS uni,
          num * CASE uni WHEN 'pf' THEN 1.0 WHEN 'nf' THEN 1e3 ELSE 1e6 END AS pf,
          CASE
            WHEN val = '' THEN ['']
            WHEN uni <> '' THEN [
              val,
              regexp_replace(CAST(round(pf / 1e3, 6) AS VARCHAR), '\.0$', '') || 'nf',
              regexp_replace(CAST(round(pf / 1e6, 6) AS VARCHAR), '\.0$', '') || 'uf',
              regexp_replace(CAST(round(pf, 3) AS VARCHAR), '\.0$', '') || 'pf'
            ]
            ELSE [val]
          END AS val_alts,
          coalesce(nullif(ctype, ''), CASE
            WHEN regexp_matches(lower(spec), 'led|diode') THEN 'LED'
            WHEN regexp_matches(lower(spec), 'capacitor|[0-9.]\s?[pnuµμ]f') THEN 'capacitor'
            WHEN regexp_matches(lower(spec), 'inductor|[0-9.]\s?[nuµμm]h') THEN 'inductor'
            ELSE 'resistor'
          END) AS kind
        FROM {{generic}}
      ) AS g
        CROSS JOIN (VALUES
          ('szlcsc_fetch', 'https://so.szlcsc.com/global.html?k=')
        ) AS v(src, pre)
        CROSS JOIN (VALUES (1), (2)) AS w(n)
        WHERE w.n = 1 OR g.raw <> ''
      )
    )
  )
)
ORDER BY line_id, src, url
