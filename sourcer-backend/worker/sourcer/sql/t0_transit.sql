-- T0 transit table (business days): dispatch from the seller, transit to the destination.
-- Row choice in s3_offers_norm.sql: seller_pattern match (regex on lower-case seller) first, then origin =
-- ships_from, then the row with both NULL (unknown origin). The dispatch_days stated on a page wins over this table.
-- sourced = at least one of the two figures was read from the seller's shipping page; the note says which.
-- Reads {{anchor}} (any existing result set, for the one-row cross join).
SELECT
  CAST(t.seller_pattern AS VARCHAR) AS seller_pattern,
  CAST(t.origin AS VARCHAR) AS origin,
  CAST(t.dispatch_days AS INTEGER) AS dispatch_days,
  CAST(t.transit_days AS INTEGER) AS transit_days,
  CAST(t.sourced AS BOOLEAN) AS sourced,
  CAST(t.note AS VARCHAR) AS note
FROM (VALUES
  ('digi-?key', CAST(NULL AS VARCHAR), 0, 2, true, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; DigiKey: dispatch 0 (assumed), transit sourced'),
  ('mouser', CAST(NULL AS VARCHAR), 0, 3, true, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; Mouser: dispatch sourced, transit assumed'),
  ('^tme\b|transfer multisort', CAST(NULL AS VARCHAR), 0, 2, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; TME: dispatch and transit assumed'),
  ('digi.?electronics', CAST(NULL AS VARCHAR), 2, 5, true, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; DiGi Electronics: dispatch and transit sourced'),
  ('win.?source', CAST(NULL AS VARCHAR), 0, 5, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; Win Source: dispatch and transit assumed'),
  (CAST(NULL AS VARCHAR), 'DE', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'AT', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'BE', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'BG', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'HR', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'CY', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'CZ', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'DK', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'EE', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'FI', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'FR', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'GR', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'HU', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'IE', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'IT', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'LV', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'LT', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'LU', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'MT', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'NL', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'PL', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'PT', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'RO', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'SK', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'SI', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'ES', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'SE', 2, 3, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: EU'),
  (CAST(NULL AS VARCHAR), 'US', 2, 4, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: US'),
  (CAST(NULL AS VARCHAR), 'HK', 2, 6, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: Asia'),
  (CAST(NULL AS VARCHAR), 'CN', 2, 6, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: Asia'),
  (CAST(NULL AS VARCHAR), 'TW', 2, 6, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: Asia'),
  (CAST(NULL AS VARCHAR), 'SG', 2, 6, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: Asia'),
  (CAST(NULL AS VARCHAR), 'KR', 2, 6, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: Asia'),
  (CAST(NULL AS VARCHAR), 'JP', 2, 6, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: Asia'),
  (CAST(NULL AS VARCHAR), 'MY', 2, 6, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers by origin: Asia'),
  (CAST(NULL AS VARCHAR), CAST(NULL AS VARCHAR), 2, 7, false, 'Germany profile, applied to all EU destinations; no customs time, duty or VAT modelled; other sellers, origin unknown')
) AS t(seller_pattern, origin, dispatch_days, transit_days, sourced, note)
CROSS JOIN (SELECT 1 AS x FROM {{anchor}} LIMIT 1) AS one
ORDER BY t.seller_pattern NULLS LAST, t.origin NULLS LAST
