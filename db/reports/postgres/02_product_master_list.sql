-- S4-DBA-03 Report 2: Active Product Master List with current price (PostgreSQL 15+)
-- Bind $1=as_of_date (DATE), supplied in the application's business timezone.
-- Current price = latest Active PRICEHIST row with effDate <= $1; future prices ignored.
SELECT
    p."prodCode", p."description", p."unit", p."status" AS "productStatus",
    ph."unitPrice" AS "currentUnitPrice", ph."effDate" AS "currentPriceEffDate",
    (ph."prodCode" IS NOT NULL) AS "hasCurrentPrice"
FROM public."PRODUCT" p
LEFT JOIN LATERAL (
    SELECT h."prodCode", h."unitPrice", h."effDate"
    FROM public."PRICEHIST" h
    WHERE h."prodCode" = p."prodCode"
      AND h."status" = 'Active'
      AND h."effDate" <= $1::date
    ORDER BY h."effDate" DESC
    LIMIT 1
) ph ON TRUE
WHERE p."status" = 'Active'
  AND $1::date IS NOT NULL
ORDER BY p."description" ASC, p."prodCode" ASC;
