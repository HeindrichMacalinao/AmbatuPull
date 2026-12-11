-- S4-DBA-03 Report 2: Active Product Master List with current price (PostgreSQL 15+)
-- Bind $1=as_of_date (DATE), supplied in the application's business timezone.
-- Current price = latest Active PRICEHIST row with effDate <= $1; future prices ignored.
SELECT
    p.prodcode AS "prodCode", p.description, p.unit,
    'Active' AS "productStatus",
    ph.unitprice AS "currentUnitPrice", ph.effdate AS "currentPriceEffDate",
    (ph.prodcode IS NOT NULL) AS "hasCurrentPrice"
FROM public.product p
LEFT JOIN LATERAL (
    SELECT h.prodcode, h.unitprice, h.effdate
    FROM public.pricehist h
    WHERE h.prodcode = p.prodcode
      AND NOT COALESCE(h.is_deleted, false)
      AND h.effdate <= $1::date
    ORDER BY h.effdate DESC
    LIMIT 1
) ph ON TRUE
WHERE NOT COALESCE(p.is_deleted, false)
  AND $1::date IS NOT NULL
ORDER BY p.description ASC, p.prodcode ASC;
