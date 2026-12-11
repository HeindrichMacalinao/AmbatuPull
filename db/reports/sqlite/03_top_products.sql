-- S4-DBA-03 Report 3: Top Products (SQLite)
-- Bind :start_date, :end_date as ISO-8601 YYYY-MM-DD; :top_n as integer 1..100.
-- Includes inactive products with qualifying historical sales.
-- salesAmount is partial for missing-price lines; missingPriceLineCount exposes them.
WITH params AS (
    SELECT CASE
        WHEN typeof(:top_n) = 'integer' AND :top_n BETWEEN 1 AND 100 THEN :top_n
        ELSE 0
    END AS top_n
), eligible_sales AS MATERIALIZED (
    SELECT transNo, salesDate
    FROM SALES
    WHERE status = 'Active'
      AND salesDate >= date(:start_date)
      AND salesDate < date(:end_date, '+1 day')
), priced_lines AS (
    SELECT
        es.transNo,
        sd.prodCode,
        sd.quantity,
        ph.unitPrice,
        CASE
            WHEN ph.unitPrice IS NULL THEN NULL
            ELSE ROUND(sd.quantity * ph.unitPrice, 2)
        END AS lineTotal
    FROM eligible_sales es
    JOIN SALESDETAIL sd
      ON sd.transNo = es.transNo
     AND sd.status = 'Active'
    LEFT JOIN PRICEHIST ph
      ON ph.prodCode = sd.prodCode
     AND ph.status = 'Active'
     AND ph.effDate = (
         SELECT ph2.effDate
         FROM PRICEHIST ph2
         WHERE ph2.prodCode = sd.prodCode
           AND ph2.status = 'Active'
           AND ph2.effDate <= es.salesDate
         ORDER BY ph2.effDate DESC
         LIMIT 1
     )
), product_totals AS (
    SELECT
        pl.prodCode,
        p.description,
        p.status AS productStatus,
        SUM(pl.quantity) AS totalQuantity,
        ROUND(COALESCE(SUM(pl.lineTotal), 0), 2) AS salesAmount,
        SUM(CASE WHEN pl.unitPrice IS NULL THEN 1 ELSE 0 END) AS missingPriceLineCount,
        COUNT(DISTINCT CASE WHEN pl.unitPrice IS NULL THEN pl.transNo END) AS incompleteTransactionCount
    FROM priced_lines pl
    LEFT JOIN PRODUCT p ON p.prodCode = pl.prodCode
    CROSS JOIN params prm
    WHERE prm.top_n > 0
    GROUP BY pl.prodCode, p.description, p.status
)
SELECT *
FROM product_totals
ORDER BY salesAmount DESC, prodCode ASC
LIMIT (SELECT top_n FROM params);
