-- T0 transit table (business days) for the run's delivery country {{param:destination}}: dispatch from the seller,
-- transit to the destination, customs clearance on the way.
-- Row choice in s3_offers_norm.sql: seller_pattern match (regex on lower-case seller) first, then origin =
-- ships_from, then the row with both NULL (unknown origin). The dispatch_days stated on a page wins over this table.
-- Transit comes from a matrix of the seller's zone (one per named seller, else the origin's region) and the
-- destination region: EU, EUR (rest of Europe), NA (US, CA, MX), ASIA, ROW (rest of the world). A parcel that stays
-- in one country takes at most 2 days. Customs: 0 inside one customs zone (the EU counts as one, so does a single
-- country), 0 for DigiKey and Mouser into the EU (they ship cleared, inside the sourced transit), 1 for DigiKey and
-- Mouser elsewhere (express broker), 2 for every other crossing and for an unknown origin. No duty or VAT.
-- sourced = at least one of the figures was read from the seller's shipping page (the EU figures of DigiKey and
-- DiGi Electronics' transit; the dispatch of Mouser and DiGi Electronics); the note says which.
-- Reads {{anchor}} (any existing result set, for the one-row cross join).
WITH eu(c) AS (
  SELECT unnest(['AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IE','IT','LV','LT','LU','MT',
                 'NL','PL','PT','RO','SK','SI','ES','SE'])
),
dest AS (
  SELECT
    d.c,
    CASE
      WHEN d.c IN (SELECT c FROM eu) THEN 'EU'
      WHEN d.c IN ('GB','CH','NO','IS','LI','AD','MC','SM','VA','GI','FO','GG','JE','IM','AL','BA','ME','MK','RS',
                   'XK','MD','UA','BY','TR') THEN 'EUR'
      WHEN d.c IN ('US','CA','MX') THEN 'NA'
      WHEN d.c IN ('CN','HK','MO','TW','JP','KR','SG','MY','TH','VN','PH','ID','IN') THEN 'ASIA'
      ELSE 'ROW'
    END AS region
  FROM (SELECT upper('{{param:destination}}') AS c) AS d
),
-- one row per seller pattern or origin; zone keys the transit matrix, home is the country it ships from
src AS (
  SELECT * FROM (VALUES
  ('digi-?key', CAST(NULL AS VARCHAR), 'digikey', 'US', 0, true, 'DigiKey'),
  ('mouser', CAST(NULL AS VARCHAR), 'mouser', 'US', 0, true, 'Mouser'),
  ('^tme\b|transfer multisort', CAST(NULL AS VARCHAR), 'tme', 'PL', 0, false, 'TME'),
  ('digi.?electronics', CAST(NULL AS VARCHAR), 'digi', 'HK', 2, false, 'DiGi Electronics'),
  ('win.?source', CAST(NULL AS VARCHAR), 'winsource', 'HK', 0, false, 'Win Source'),
  (CAST(NULL AS VARCHAR), 'US', 'US', 'US', 2, false, 'other sellers by origin: US'),
  (CAST(NULL AS VARCHAR), 'HK', 'ASIA', 'HK', 2, false, 'other sellers by origin: Asia'),
  (CAST(NULL AS VARCHAR), 'CN', 'ASIA', 'CN', 2, false, 'other sellers by origin: Asia'),
  (CAST(NULL AS VARCHAR), 'TW', 'ASIA', 'TW', 2, false, 'other sellers by origin: Asia'),
  (CAST(NULL AS VARCHAR), 'SG', 'ASIA', 'SG', 2, false, 'other sellers by origin: Asia'),
  (CAST(NULL AS VARCHAR), 'KR', 'ASIA', 'KR', 2, false, 'other sellers by origin: Asia'),
  (CAST(NULL AS VARCHAR), 'JP', 'ASIA', 'JP', 2, false, 'other sellers by origin: Asia'),
  (CAST(NULL AS VARCHAR), 'MY', 'ASIA', 'MY', 2, false, 'other sellers by origin: Asia'),
  (CAST(NULL AS VARCHAR), CAST(NULL AS VARCHAR), 'unknown', CAST(NULL AS VARCHAR), 2, false,
   'other sellers, origin unknown')
  ) AS v(seller_pattern, origin, zone, home, dispatch_days, express, label)
  UNION ALL
  SELECT CAST(NULL AS VARCHAR), c, 'EU', c, 2, false, 'other sellers by origin: EU' FROM eu
),
-- transit business days, seller zone x destination region (sourced: the figure is from the seller's page)
transit(zone, region, days, sourced) AS (
  VALUES
  ('digikey', 'EU', 2, true), ('digikey', 'EUR', 3, false), ('digikey', 'NA', 2, false),
  ('digikey', 'ASIA', 3, false), ('digikey', 'ROW', 4, false),
  ('mouser', 'EU', 3, false), ('mouser', 'EUR', 3, false), ('mouser', 'NA', 2, false),
  ('mouser', 'ASIA', 3, false), ('mouser', 'ROW', 4, false),
  ('tme', 'EU', 2, false), ('tme', 'EUR', 3, false), ('tme', 'NA', 5, false),
  ('tme', 'ASIA', 5, false), ('tme', 'ROW', 6, false),
  ('digi', 'EU', 5, true), ('digi', 'EUR', 5, false), ('digi', 'NA', 5, false),
  ('digi', 'ASIA', 3, false), ('digi', 'ROW', 6, false),
  ('winsource', 'EU', 5, false), ('winsource', 'EUR', 5, false), ('winsource', 'NA', 5, false),
  ('winsource', 'ASIA', 3, false), ('winsource', 'ROW', 6, false),
  ('EU', 'EU', 3, false), ('EU', 'EUR', 4, false), ('EU', 'NA', 6, false), ('EU', 'ASIA', 7, false), ('EU', 'ROW', 8, false),
  ('US', 'EU', 4, false), ('US', 'EUR', 4, false), ('US', 'NA', 3, false), ('US', 'ASIA', 6, false), ('US', 'ROW', 7, false),
  ('ASIA', 'EU', 6, false), ('ASIA', 'EUR', 6, false), ('ASIA', 'NA', 6, false), ('ASIA', 'ASIA', 4, false), ('ASIA', 'ROW', 8, false),
  ('unknown', 'EU', 7, false), ('unknown', 'EUR', 7, false), ('unknown', 'NA', 7, false), ('unknown', 'ASIA', 7, false),
  ('unknown', 'ROW', 9, false)
),
r AS (
  SELECT
    s.*,
    dest.c AS dest_c,
    dest.region,
    CASE WHEN s.home = dest.c THEN least(tr.days, 2) ELSE tr.days END AS transit_days,
    s.home = dest.c AS domestic,
    CASE
      WHEN s.home IS NULL THEN 2
      WHEN s.home = dest.c OR (s.home IN (SELECT c FROM eu) AND dest.region = 'EU') THEN 0
      WHEN s.zone IN ('digikey', 'mouser') AND dest.region = 'EU' THEN 0
      WHEN s.express THEN 1
      ELSE 2
    END AS customs_days,
    (tr.sourced AND s.home <> dest.c) OR s.zone IN ('mouser', 'digi') AS sourced
  FROM src AS s
  CROSS JOIN dest
  JOIN transit AS tr ON tr.zone = s.zone AND tr.region = dest.region
)
SELECT
  CAST(r.seller_pattern AS VARCHAR) AS seller_pattern,
  CAST(r.origin AS VARCHAR) AS origin,
  CAST(r.dispatch_days AS INTEGER) AS dispatch_days,
  CAST(r.transit_days AS INTEGER) AS transit_days,
  CAST(r.customs_days AS INTEGER) AS customs_days,
  CAST(r.sourced AS BOOLEAN) AS sourced,
  CAST(
    'to ' || r.dest_c || ' (' || r.region || CASE WHEN r.domestic THEN ', domestic' ELSE '' END || '); ' || r.label
    || ': transit ' || CAST(r.transit_days AS VARCHAR) || ' bd, customs ' || CAST(r.customs_days AS VARCHAR)
    || ' bd; no duty or VAT modelled' AS VARCHAR
  ) AS note
FROM r
CROSS JOIN (SELECT 1 AS x FROM {{anchor}} LIMIT 1) AS one
ORDER BY r.seller_pattern NULLS LAST, r.origin NULLS LAST
