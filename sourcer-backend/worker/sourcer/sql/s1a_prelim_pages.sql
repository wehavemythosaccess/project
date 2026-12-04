-- S1a: preliminary identity / lifecycle / availability, one extracted row per relevant page.
-- Reads the BOM seed {{seed}} and the search terms {{terms}} (line_id, term, excl; built by the worker, see
-- pipeline.terms_sql): the BOM string of every line, plus the spellings the resolve step found (the part number as
-- distributors list it), and the line's excluded near variants (dotless keys joined by '|', '' for none).
-- Fan-out: one row per (line, term, phrase), 4 phrases, one WEB_SEARCH expression per row
-- (the 'eol' and 'package' phrases were dropped for speed: lifecycle and datasheet pages carry the same data)
-- (lateral search returns at most 10 pages per input row).
-- key = normalised MPN (dots kept); p_01's vendor-prefix regex is kept but falls back to the full
-- normalised MPN when the MPN has no 4-digit run (p_01 returned '' there, which matches every page).
-- Prefilter: normalised url+title contains key (dots kept) OR dotless url+title contains dotless key
-- (DigiKey/Mouser URLs turn '.' into '-'); the key is that of the term the page was found for, so a page is kept
-- when it names the BOM string or one of the resolved spellings. A page whose dotless url+title contains an
-- excluded variant is dropped. excl is carried so that S1 drops pages whose extracted part number is excluded.
SELECT
  line_id,
  bom_mpn,
  key,
  phrase,
  excl,
  url,
  title,
  SEM_EXTRACT(
    content,
    'the electronic component this page is about',
    listed_mpn := 'full manufacturer part number of the device this page is about, exactly as the page writes it for ordering, including any packaging suffix',
    maker := 'name of the company that makes the device (not the seller)',
    package := 'package or case name of the device as stated, with pin count',
    pins := 'number of pins or terminals of the package, number only',
    body_mm := 'package body length and width in mm, format LxW, numbers only',
    function := 'what the device is, in at most 8 words',
    lifecycle := 'product lifecycle or production status of the device exactly as the page states it (a status field or notice), not inferred',
    seller := 'name of the company that publishes this page or sells the device on it',
    stock := 'quantity of the device currently in stock on this page, as written',
    unit_price := 'lowest-quantity unit price of the device on this page, number only',
    currency := 'currency of unit_price, ISO 4217 code',
    lead_time := 'manufacturer or factory lead time as written',
    evidence := 'per_field'
  ) AS x
FROM (
  SELECT
    line_id,
    bom_mpn,
    key,
    phrase,
    excl,
    UNNEST(WEB_SEARCH(q), recursive := true)
  FROM (
    SELECT
      s.line_id,
      s.mpn AS bom_mpn,
      coalesce(
        nullif(regexp_extract(regexp_replace(upper(t.term), '[^A-Z0-9.]', '', 'g'), '[A-Z]*[0-9]{4,}.*', 0), ''),
        regexp_replace(upper(t.term), '[^A-Z0-9.]', '', 'g')
      ) AS key,
      CAST(t.excl AS VARCHAR) AS excl,
      v.phrase,
      t.term || v.suffix AS q
    FROM {{seed}} AS s
    JOIN {{terms}} AS t ON t.line_id = s.line_id
    CROSS JOIN (VALUES
      ('datasheet', ' datasheet'),
      ('lifecycle', ' product status lifecycle'),
      ('digikey', ' digikey'),
      ('stock', ' price stock distributor')
    ) AS v(phrase, suffix)
  )
)
WHERE (contains(regexp_replace(upper(url || ' ' || coalesce(title, '')), '[^A-Z0-9.]', '', 'g'), key)
   OR contains(regexp_replace(upper(url || ' ' || coalesce(title, '')), '[^A-Z0-9]', '', 'g'), replace(key, '.', '')))
  AND NOT (excl <> '' AND list_bool_or(list_transform(string_split(excl, '|'),
        e -> contains(regexp_replace(upper(url || ' ' || coalesce(title, '')), '[^A-Z0-9]', '', 'g'), e))))
ORDER BY line_id, url
