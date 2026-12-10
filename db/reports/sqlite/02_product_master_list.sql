-- S4-DBA-03 Report 2: Active Product Master List with current price (SQLite)
-- Bind :as_of_date as ISO-8601 YYYY-MM-DD using the application's business timezone.
-- Current price = latest Active PRICEHIST row with effDate <= :as_of_date; future prices ignored.
SELECT
    p.prodCode,
    p.description,
    p.unit,
    p.status AS productStatus,
    ph.unitPrice AS currentUnitPrice,
    ph.effDate AS currentPriceEffDate,
    CASE WHEN ph.prodCode IS NULL THEN 0 ELSE 1 END AS hasCurrentPrice
FROM PRODUCT p
LEFT JOIN PRICEHIST ph
    ON ph.prodCode = p.prodCode
   AND ph.status = 'Active'
   AND ph.effDate = (
       SELECT MAX(ph2.effDate)
       FROM PRICEHIST ph2
       WHERE ph2.prodCode = p.prodCode
         AND ph2.status = 'Active'
         AND ph2.effDate <= date(:as_of_date)
   )
WHERE p.status = 'Active'
  AND date(:as_of_date) IS NOT NULL
ORDER BY p.description ASC, p.prodCode ASC;
