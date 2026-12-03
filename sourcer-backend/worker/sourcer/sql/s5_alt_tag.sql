-- S5: one row per (line, alternative) with the drop-in tag. Reads {{alt_extract}} (S5X, one row per page and
-- alternative) and {{alt_seed}} (S5S). Breadth over accuracy: no row is dropped for being doubtful, doubt goes into
-- the tag and tag_basis. Dropped on purpose: the original itself, and distributor catalogue numbers (-ND, nnn-).
-- Tags:
--   drop_in        SQL packing-suffix rule ("suffix twin"): the alternative key is the original key plus or minus
--                  1-3 letters at the end, same maker (when stated), no different stated grade, package not
--                  different, AND the twin guard holds: orderable on a majority of its pages, not a bare family
--                  name, found on >= 2 hosts or on a maker / standard-distributor domain, and the page-stated
--                  difference class is none / packing only / unknown (not a nominal value, pin function or device
--                  type change).
--   drop_in_check  a twin that fails only the host test, or: SQL package match = same, orderable, not a family
--                  name, the page states a difference or a compatibility statement, and a known difference class.
--   not_drop_in    package differs (SQL compare), function / value / pin function differs, or another device type.
--   unverified     everything else (package unknown, not orderable, no statement, ...).
-- Extra columns (kept by the mapper in extra_json): qty_per_board, family_name_only, same_fn_yes, same_fn_no,
-- is_twin, orig_lifecycle_flag, flag_reason.
SELECT
  line_id,
  orig_mpn AS mpn,
  alt_mpn AS search_mpn,
  'alternative' AS role,
  alt_manufacturer,
  tag AS drop_in,
  tag_basis,
  diff_class,
  pkg_match,
  alt_pkg,
  alt_orderable AND NOT family_name_only AS orderable,
  relations,
  compat,
  diffs,
  n_pages,
  n_hosts,
  evidence,
  urls,
  qty_per_board,
  family_name_only,
  same_fn_yes,
  same_fn_no,
  twin AS is_twin,
  contains(coalesce(flag_reason, ''), 'lifecycle') AS orig_lifecycle_flag,
  flag_reason
FROM (
  SELECT
    *,
    CASE
      WHEN twin_core AND host_ok AND diff_class IN ('none', 'packing only', 'unknown') THEN 'drop_in'
      WHEN twin_core AND NOT host_ok AND diff_class IN ('none', 'packing only', 'unknown') THEN 'drop_in_check'
      WHEN unrelated THEN 'not_drop_in'
      WHEN pkg_match = 'different' THEN 'not_drop_in'
      WHEN diff_class LIKE 'different%' OR same_fn_no > same_fn_yes THEN 'not_drop_in'
      WHEN pkg_match = 'same' AND alt_orderable AND NOT family_name_only AND has_page_support
        AND (diffs IS NOT NULL OR compat IS NOT NULL)
        AND diff_class <> 'unknown' THEN 'drop_in_check'
      ELSE 'unverified'
    END AS tag,
    CASE
      WHEN twin_core AND host_ok AND diff_class IN ('none', 'packing only', 'unknown')
        THEN 'suffix-twin rule (SQL): same maker, key differs from the original only by trailing letters (' || suffix_chars || '), orderable, seen on ' || CAST(n_hosts AS VARCHAR) || ' host(s)' || CASE WHEN auth_host THEN ', incl. maker/distributor domain' ELSE '' END || '; page difference class ' || diff_class
      WHEN twin_core AND NOT host_ok AND diff_class IN ('none', 'packing only', 'unknown')
        THEN 'downgraded to check: suffix twin (' || suffix_chars || ') but seen on only ' || CAST(n_hosts AS VARCHAR) || ' host and not on a maker or standard-distributor domain'
      WHEN unrelated THEN 'other device type and not the original family (page says different function on ' || CAST(same_fn_no AS VARCHAR) || ' page(s)); kept for breadth'
      WHEN pkg_match = 'different' THEN 'package differs (SQL compare): ' || pkg_basis
      WHEN diff_class LIKE 'different%' OR same_fn_no > same_fn_yes THEN 'function, value or pin function differs: ' || coalesce(nullif(diff_class, 'unknown'), 'same_function=no on most pages')
        || CASE WHEN twin THEN '; twin guard failed (not a drop-in)' ELSE '' END
      WHEN pkg_match = 'same' AND alt_orderable AND NOT family_name_only AND has_page_support
        AND (diffs IS NOT NULL OR compat IS NOT NULL)
        AND diff_class <> 'unknown' THEN 'same package (' || pkg_basis || ') and stated difference class: ' || diff_class
        || CASE WHEN twin THEN '; twin rule not met: ' || twin_fail ELSE '' END
      ELSE 'unverified: ' || concat_ws('; ',
        CASE WHEN pkg_match <> 'same' THEN 'package ' || pkg_match || ' (' || pkg_basis || ')' END,
        CASE WHEN NOT alt_orderable THEN 'not marked orderable on most pages' END,
        CASE WHEN family_name_only THEN 'bare family name' END,
        CASE WHEN NOT has_page_support THEN 'no page quote names the part' END,
        CASE WHEN diffs IS NULL AND compat IS NULL THEN 'no stated difference or compatibility' END,
        CASE WHEN diff_class = 'unknown' THEN 'difference class unknown' END,
        CASE WHEN twin THEN 'twin rule not met: ' || twin_fail END)
    END AS tag_basis
  FROM (
    SELECT
      *,
      (twin AND grade_equal AND mfr_ok AND alt_orderable AND NOT family_name_only
        AND pkg_match <> 'different' AND diff_class NOT LIKE 'different%') AS twin_core,
      concat_ws('; ',
        CASE WHEN NOT grade_equal THEN 'stated grade ' || coalesce(alt_grade, '?') END,
        CASE WHEN NOT mfr_ok THEN 'other maker' END,
        CASE WHEN NOT alt_orderable THEN 'not orderable on a majority of pages' END,
        CASE WHEN family_name_only THEN 'bare family name' END,
        CASE WHEN pkg_match = 'different' THEN 'package differs' END,
        CASE WHEN diff_class LIKE 'different%' THEN diff_class END,
        CASE WHEN NOT host_ok THEN 'single host, no maker/distributor domain' END) AS twin_fail
    FROM (
      SELECT
        *,
        lower(coalesce(SEM_EXTRACT(
          'ORIGINAL: ' || orig_mpn || ', ' || coalesce(function_desc, '')
            || chr(10) || 'ALTERNATIVE: ' || alt_mpn || ', key rating ' || coalesce(alt_key_rating, 'not stated')
            || ', grade ' || coalesce(alt_grade, 'not stated') || ', page relation ' || coalesce(relations, '')
            || chr(10) || 'STATED DIFFERENCES: ' || coalesce(diffs, 'none stated')
            || chr(10) || 'COMPATIBILITY STATEMENTS: ' || coalesce(compat, 'none'),
          'the most serious difference of ALTERNATIVE versus ORIGINAL as one category: "none"; "packing only"; "qualification grade"; "tolerance or performance" (same nominal value, different accuracy, speed grade, ESD, current or temperature range); "lower rating" (lower maximum voltage or current); "different nominal value" (other output voltage, threshold, timing option, logic density or memory size); "different pin function" (changed pin assignment, enable polarity, feedback versus power-good pin); "different device type or channel count"; "unknown" when the text does not say'
        ), 'unknown')) AS diff_class
      FROM (
        SELECT
          *,
          (starts_with(alt_key, fam_key)
            AND (starts_with(alt_key, orig_key) OR starts_with(orig_key, alt_key))
            AND abs(length(alt_key) - length(orig_key)) BETWEEN 1 AND 3
            AND regexp_matches(CASE WHEN length(alt_key) > length(orig_key) THEN substr(alt_key, length(orig_key) + 1) ELSE substr(orig_key, length(alt_key) + 1) END, '^[A-Z]+$')) AS twin,
          CASE WHEN length(alt_key) > length(orig_key) THEN substr(alt_key, length(orig_key) + 1) ELSE substr(orig_key, length(alt_key) + 1) END AS suffix_chars,
          (alt_grade IS NULL) AS grade_equal,
          (am = '' OR am = om) AS mfr_ok,
          (n_hosts >= 2 OR auth_host
            OR (am <> '' AND len(list_filter(all_urls, u -> contains(lower(u), am))) > 0)) AS host_ok,
          (same_fn_no > same_fn_yes AND NOT starts_with(alt_key, fam_key)) AS unrelated,
          CASE
            WHEN alt_pin IS NOT NULL AND pin_count IS NOT NULL AND abs(alt_pin - pin_count) > 1 THEN 'different'
            WHEN alt_body_a IS NOT NULL AND body_l_mm IS NOT NULL
              AND (abs(alt_body_a - body_l_mm) > 0.25 OR abs(alt_body_b - body_w_mm) > 0.25) THEN 'different'
            WHEN alt_body_a IS NOT NULL AND body_l_mm IS NOT NULL THEN 'same'
            WHEN alt_pin = pin_count AND orig_tok <> '' AND orig_tok = alt_tok THEN 'same'
            WHEN alt_pin IS NULL AND orig_tok <> '' AND alt_tok <> '' AND orig_tok <> alt_tok THEN 'different'
            ELSE 'unknown'
          END AS pkg_match,
          'orig ' || coalesce(pkg_type, '?') || ' ' || coalesce(CAST(pin_count AS VARCHAR), '?') || 'p ' || coalesce(CAST(body_l_mm AS VARCHAR), '?') || 'x' || coalesce(CAST(body_w_mm AS VARCHAR), '?')
            || '; alt ' || coalesce(alt_pkg, '?') AS pkg_basis
        FROM (
          SELECT
            g.*,
            s.manufacturer,
            s.function_desc,
            s.flag_reason,
            s.qty_per_board,
            s.pkg_type,
            s.pin_count,
            s.body_l_mm,
            s.body_w_mm,
            regexp_replace(upper(s.family_base), '[^A-Z0-9]', '', 'g') AS fam_key,
            regexp_replace(upper(s.mpn), '[^A-Z0-9]', '', 'g') AS orig_key,
            replace(regexp_extract(upper(s.pkg_type), '(SOIC|TSSOP|MSOP|SOT-?223|TSOT|SOT-?23|SOT-?89|TO-?220|TO-?252|DPAK|QFN|DFN|SON|LQFP|TQFP|BGA|DIP)', 1), '-', '') AS orig_tok,
            replace(regexp_extract(upper(coalesce(g.alt_pkg, '')), '(SOIC|TSSOP|MSOP|SOT-?223|TSOT|SOT-?23|SOT-?89|TO-?220|TO-?252|DPAK|QFN|DFN|SON|LQFP|TQFP|BGA|DIP)', 1), '-', '') AS alt_tok,
            regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
              regexp_extract(lower(coalesce(s.manufacturer, '')), '[a-z0-9]+', 0),
              '^(xilinx)$', 'amd'), '^(linear|maxim|adi)$', 'analog'), '^(atmel|microsemi)$', 'microchip'),
              '^(national|ti)$', 'texas'), '^(st|stm)$', 'stmicroelectronics') AS om,
            regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
              regexp_extract(lower(coalesce(g.alt_manufacturer, '')), '[a-z0-9]+', 0),
              '^(xilinx)$', 'amd'), '^(linear|maxim|adi)$', 'analog'), '^(atmel|microsemi)$', 'microchip'),
              '^(national|ti)$', 'texas'), '^(st|stm)$', 'stmicroelectronics') AS am,
            EXISTS (
              SELECT 1 FROM {{alt_extract}} AS o
              WHERE o.line_id = g.line_id
                AND starts_with(regexp_replace(upper(o.alt_mpn), '[^A-Z0-9]', '', 'g'), g.alt_key)
                AND length(regexp_replace(upper(o.alt_mpn), '[^A-Z0-9]', '', 'g')) > length(g.alt_key) + 2
            ) AS family_name_only
          FROM (
            SELECT
              line_id,
              orig_mpn,
              regexp_replace(upper(alt_mpn), '[^A-Z0-9]', '', 'g') AS alt_key,
              mode(alt_mpn) AS alt_mpn,
              mode(alt_manufacturer) AS alt_manufacturer,
              sum(CASE WHEN alt_is_orderable = 'yes' THEN 1 ELSE 0 END) * 2 > count(*) AS alt_orderable,
              sum(CASE WHEN same_function = 'yes' THEN 1 ELSE 0 END) AS same_fn_yes,
              sum(CASE WHEN same_function = 'no' THEN 1 ELSE 0 END) AS same_fn_no,
              mode(TRY_CAST(alt_pin_count AS INTEGER)) AS alt_pin,
              mode(TRY_CAST(regexp_extract_all(alt_body_mm, '[0-9]+(?:\.[0-9]+)?')[1] AS DOUBLE)) AS b1,
              mode(TRY_CAST(regexp_extract_all(alt_body_mm, '[0-9]+(?:\.[0-9]+)?')[2] AS DOUBLE)) AS b2,
              greatest(b1, b2) AS alt_body_a,
              least(b1, b2) AS alt_body_b,
              substr(coalesce(mode(alt_pkg_type), '') || ' ' || coalesce(mode(alt_pkg_code), '') || ' ' || coalesce(CAST(mode(TRY_CAST(alt_pin_count AS INTEGER)) AS VARCHAR), '?') || 'p ' || coalesce(mode(alt_body_mm), '?'), 1, 120) AS alt_pkg,
              lower(mode(alt_grade)) AS alt_grade,
              mode(alt_key_rating) AS alt_key_rating,
              string_agg(DISTINCT relation, '|') AS relations,
              substr(string_agg(DISTINCT compat_statement, ' | '), 1, 400) AS compat,
              substr(string_agg(DISTINCT differences, ' | '), 1, 500) AS diffs,
              count(DISTINCT url) AS n_pages,
              count(DISTINCT regexp_extract(url, '^https?://(?:www\.)?([^/]+)', 1)) AS n_hosts,
              bool_or(regexp_matches(url, '(?i)://([a-z0-9-]+\.)*(digikey|mouser|farnell|newark|arrow|avnet|tme|rs-online|lcsc)\.')) AS auth_host,
              list(DISTINCT url) AS all_urls,
              bool_or(NOT starts_with(coalesce(alt_mpn_evidence[1], 'ORIGINAL PART'), 'ORIGINAL PART')) AS has_page_support,
              list_slice(list(DISTINCT substr(coalesce(compat_statement_evidence[1], differences_evidence[1], alt_mpn_evidence[1]), 1, 220)), 1, 3) AS evidence,
              list_slice(list(DISTINCT url), 1, 5) AS urls
            FROM {{alt_extract}}
            WHERE alt_mpn IS NOT NULL
              AND NOT regexp_matches(upper(alt_mpn), '-ND$|^[0-9]{3}-')
              AND regexp_replace(upper(alt_mpn), '[^A-Z0-9]', '', 'g') <> regexp_replace(upper(orig_mpn), '[^A-Z0-9]', '', 'g')
            GROUP BY line_id, orig_mpn, regexp_replace(upper(alt_mpn), '[^A-Z0-9]', '', 'g')
          ) AS g
          JOIN {{alt_seed}} AS s
            ON s.line_id = g.line_id
        )
      )
    )
  )
)
ORDER BY line_id, CASE tag WHEN 'drop_in' THEN 1 WHEN 'drop_in_check' THEN 2 WHEN 'unverified' THEN 3 ELSE 4 END, n_pages DESC
