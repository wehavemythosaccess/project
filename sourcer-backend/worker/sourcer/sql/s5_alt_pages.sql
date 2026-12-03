-- S5P: alternative searches, one WEB_SEARCH expression per (line, phrase) row, because a per-row search returns
-- at most 10 pages per input row. Reads {{alt_seed}} (S5S).
-- The page text is NOT selected here (a query may not return full content). The server stores the searched
-- pages of a per-row search as a side result set (columns url, title, content, query; the response note reads
-- "Per-row search pages saved as result set rXXXX"). The worker passes that side set to S5X as its alt_pages input.
-- This query's own rows only record which pages were found: one row per (line, phrase, page).
-- The phrase list is repeated verbatim in s5_alt_extract.sql, which rebuilds the same query text to attribute
-- the stored pages to (line, phrase). Keep both lists and the q expression in step.
SELECT
  line_id,
  mpn,
  phrase,
  url,
  title,
  length(content) AS content_len
FROM (
  SELECT
    line_id,
    mpn,
    phrase,
    UNNEST(WEB_SEARCH(q), recursive := true)
  FROM (
    SELECT
      s.line_id,
      s.mpn,
      v.phrase,
      CASE v.kind
        WHEN 'mpn' THEN v.prefix || s.mpn || v.suffix
        WHEN 'fam' THEN v.prefix || s.family_base || v.suffix
        WHEN 'famfn' THEN v.prefix || s.family_base || v.suffix || coalesce(s.function_desc, '')
        ELSE v.prefix || s.family_base || v.suffix || trim(regexp_replace(coalesce(s.pkg_type, ''), '\(.*$', '')) || ' ' || coalesce(s.function_desc, '')
      END AS q
    FROM {{alt_seed}} AS s
    CROSS JOIN (VALUES
      ('xref', 'mpn', '', ' cross reference'),
      ('alt', 'mpn', '', ' alternative replacement part'),
      ('pincompat', 'mpn', '', ' pin compatible equivalent'),
      ('similar', 'mpn', '', ' substitute similar parts'),
      ('dropin', 'mpn', '', ' drop-in replacement'),
      ('digikey_sub', 'mpn', '', ' substitutes similar products digikey'),
      ('octopart', 'mpn', 'site:octopart.com ', ''),
      ('findchips', 'mpn', 'site:findchips.com ', ''),
      ('second_source', 'famfn', '', ' second source equivalent '),
      ('pin_to_pin', 'fam', '', ' pin-to-pin compatible other manufacturer'),
      ('equiv_pkg', 'famfnpkg', '', ' equivalent ')
    ) AS v(phrase, kind, prefix, suffix)
  )
)
ORDER BY line_id, phrase, url
