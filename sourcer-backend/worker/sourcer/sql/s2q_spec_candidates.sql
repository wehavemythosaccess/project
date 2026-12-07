-- S2Q candidates for spec lines (the part chat, issue #96), pure SQL. Reads {{spec}} (line_id, spec, qty_per_board,
-- queries, words) and {{spec_raw}} (S1Q output). Output has the candidates shape of S2 / S2G, so s3_offers_raw.sql can
-- price it:
--   line_id BIGINT, mpn = spec text, search_mpn = chosen part number, role = 'spec_match', drop_in = 'unverified',
--   qty_per_board BIGINT, maker, typed NULL package, pins, body_mm, lifecycle and lifecycle_any, plus extras:
--   function, descr, params, unit_price_usd, currency, in_stock_n, match_level (words found), aux, src, url, n_pages,
--   tag_basis.
-- Unlike generic_match, role spec_match is priced like a BOM part number: S3R's six phrasings and its DigiKey branch.
-- A product is kept when it has a part number (with a digit). match_level is how many of the spec's words its own text
-- (description and parameters, not the part number: '10k' is in CRCW020110K5FNED, a 10.5k part) shows, a word that
-- starts with a digit only where no digit or dot comes before it; with no own text, the words of the page it came
-- from count. aux: an evaluation board, kit or module when the spec does not ask for one. Rank per line: not aux
-- first, match_level, in stock first, unit price (rough USD), then part number; one row per distinct part number, at
-- most {{param:max_generic}} per line.
SELECT
  CAST(line_id AS BIGINT) AS line_id,
  CAST(spec AS VARCHAR) AS mpn,
  CAST(part_no AS VARCHAR) AS search_mpn,
  CAST('spec_match' AS VARCHAR) AS role,
  CAST('unverified' AS VARCHAR) AS drop_in,
  CAST(qty_per_board AS BIGINT) AS qty_per_board,
  CAST(maker AS VARCHAR) AS maker,
  CAST(NULL AS VARCHAR) AS package,
  CAST(NULL AS INTEGER) AS pins,
  CAST(NULL AS VARCHAR) AS body_mm,
  CAST(NULL AS VARCHAR) AS lifecycle,
  CAST(NULL AS VARCHAR) AS lifecycle_any,
  CAST(NULL AS VARCHAR) AS "function",
  CAST(descr AS VARCHAR) AS descr,
  CAST(params AS VARCHAR) AS params,
  CAST(price_usd AS DOUBLE) AS unit_price_usd,
  CAST(currency AS VARCHAR) AS currency,
  CAST(stock_n AS BIGINT) AS in_stock_n,
  CAST(match_level AS INTEGER) AS match_level,
  CAST(aux AS BOOLEAN) AS aux,
  CAST(src AS VARCHAR) AS src,
  CAST(url AS VARCHAR) AS url,
  CAST(n_pages AS BIGINT) AS n_pages,
  CAST('spec match, ' || match_level || ' of ' || n_words || ' words' AS VARCHAR) AS tag_basis
FROM (
  SELECT
    *,
    row_number() OVER (
      PARTITION BY line_id
      ORDER BY aux, match_level DESC, (coalesce(stock_n, 0) > 0) DESC, price_usd ASC NULLS LAST, stock_n DESC NULLS LAST, part_no
    ) AS rk
  FROM (
    SELECT
      *,
      row_number() OVER (
        PARTITION BY line_id, pn_key
        ORDER BY aux, match_level DESC, (coalesce(stock_n, 0) > 0) DESC, price_usd ASC NULLS LAST, stock_n DESC NULLS LAST
      ) AS dup,
      count(DISTINCT url) OVER (PARTITION BY line_id, pn_key) AS n_pages
    FROM (
      SELECT
        *,
        CASE WHEN own_known THEN own_hits ELSE page_hits END AS match_level
      FROM (
        SELECT
          g.line_id,
          g.spec,
          g.qty_per_board,
          len(g.words) AS n_words,
          r.part_no,
          regexp_replace(upper(r.part_no), '[^A-Z0-9.]', '', 'g') AS pn_key,
          r.maker,
          r.descr,
          r.params,
          r.currency,
          r.src,
          r.url,
          r.hits AS page_hits,
          try_cast(replace(regexp_extract(CAST(r.in_stock AS VARCHAR), '([0-9][0-9,]*)', 1), ',', '') AS BIGINT) AS stock_n,
          CASE WHEN try_cast(CAST(r.unit_price AS VARCHAR) AS DOUBLE) > 0
               THEN try_cast(CAST(r.unit_price AS VARCHAR) AS DOUBLE)
                    * CASE upper(CAST(r.currency AS VARCHAR))
                        WHEN 'EUR' THEN 1.1 WHEN 'GBP' THEN 1.3 WHEN 'CHF' THEN 1.15 WHEN 'CNY' THEN 0.14
                        WHEN 'JPY' THEN 0.0065 ELSE 1.0 END
          END AS price_usd,
          (r.descr IS NOT NULL OR r.params IS NOT NULL) AS own_known,
          regexp_replace(lower(replace(replace(replace(
            coalesce(CAST(r.descr AS VARCHAR), '') || ' ' || coalesce(CAST(r.params AS VARCHAR), ''),
            ' ', ''), 'µ', 'u'), 'μ', 'u')), '(^|[^0-9.])([0-9])', '\1#\2', 'g') AS own_txt,
          len(list_filter(g.words, w -> contains(own_txt, CASE WHEN regexp_matches(w, '^[0-9]') THEN '#' || w ELSE w END))) AS own_hits,
          (regexp_matches(coalesce(CAST(r.descr AS VARCHAR), '') || ' ' || coalesce(CAST(r.params AS VARCHAR), ''),
                          '(?i)\b(eval(uation)?|evm|dev(elopment)?\s+(board|kit)|demo(nstration)?|starter|kit|module)\b')
             OR regexp_matches(CAST(r.part_no AS VARCHAR), '(?i)(evm|eval|evk)'))
            AND NOT regexp_matches(g.spec, '(?i)\b(eval(uation)?|evm|board|kit|module|demo)\b') AS aux
        FROM {{spec}} AS g
        JOIN {{spec_raw}} AS r ON r.line_id = g.line_id
        WHERE r.part_no IS NOT NULL
          AND regexp_matches(CAST(r.part_no AS VARCHAR), '[0-9]')
          AND length(trim(CAST(r.part_no AS VARCHAR))) >= 3
      )
    )
  )
  WHERE dup = 1
)
WHERE rk <= {{param:max_generic}}
ORDER BY line_id, rk
