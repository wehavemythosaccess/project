-- S5X: extraction of alternative parts from the stored search pages. Reads {{alt_pages}} (the side result set
-- of S5P: url, title, content, query) and {{alt_seed}}. Pages are attributed to (line, phrase) by rebuilding the
-- exact query text of S5P. The only hard filter is the exact test that the page mentions the original's family
-- base (a page about another part number is dropped); everything else is kept and judged in S5.
-- SEM_EXTRACT_ALL sits in the outermost SELECT; the join is inside the FROM subquery.
SELECT
  line_id,
  orig_mpn,
  phrase,
  url,
  title,
  UNNEST(
    SEM_EXTRACT_ALL(
      'ORIGINAL PART: ' || orig_mpn || ' (' || coalesce(function_desc, '') || ')' || chr(10) || substr(content, 1, 40000),
      'an electronic component that this page presents as an alternative, replacement, substitute, equivalent, cross-reference, similar part or other variant of the ORIGINAL PART named in the first line; not the ORIGINAL PART itself',
      alt_mpn := 'manufacturer part number of the alternative exactly as written on the page, with all package and packing suffixes',
      alt_is_orderable := 'yes if alt_mpn is a complete orderable part number including package code, no if it is only a device or family name',
      alt_manufacturer := 'manufacturer of the alternative part',
      relation := 'how the page relates the alternative to the original, one of: direct replacement, pin-to-pin compatible, functional equivalent, similar part, same family other variant, upgrade, unspecified',
      compat_statement := 'what the page says about pin, footprint or drop-in compatibility of the alternative with the original; NULL if nothing is said',
      same_function := 'yes if the alternative is the same kind of device as the ORIGINAL PART with the same channel count, no otherwise',
      alt_pkg_type := 'package type name of the alternative as stated, without pin count',
      alt_pkg_code := 'manufacturer package designator code of the alternative, if stated',
      alt_pin_count := 'number of pins or terminals of the alternative package, number only',
      alt_body_mm := 'package body length and width of the alternative in mm, format LxW, numbers only',
      alt_grade := 'temperature or qualification grade of the alternative: commercial, industrial, automotive or military; NULL unless stated',
      alt_key_rating := 'the rating that distinguishes the alternative within its family: output voltage, logic density, speed grade, data rate, channel count',
      differences := 'differences between the alternative and the original that the page states',
      evidence := 'per_field'
    ),
    recursive := true
  )
FROM (
  SELECT DISTINCT ON (s.line_id, p.url)
    s.line_id,
    s.mpn AS orig_mpn,
    s.function_desc,
    q.phrase,
    p.url,
    p.title,
    p.content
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
  ) AS q(phrase, kind, prefix, suffix)
  JOIN {{alt_pages}} AS p
    ON p.query = CASE q.kind
      WHEN 'mpn' THEN q.prefix || s.mpn || q.suffix
      WHEN 'fam' THEN q.prefix || s.family_base || q.suffix
      WHEN 'famfn' THEN q.prefix || s.family_base || q.suffix || coalesce(s.function_desc, '')
      ELSE q.prefix || s.family_base || q.suffix || trim(regexp_replace(coalesce(s.pkg_type, ''), '\(.*$', '')) || ' ' || coalesce(s.function_desc, '')
    END
  WHERE contains(upper(p.content), upper(s.family_base))
)
ORDER BY line_id, url
