-- S4-DBA-03 Report 3: Top Products (SQLite)
-- Bind :start_date, :end_date as ISO-8601 YYYY-MM-DD; :top_n as integer 1..100.
-- Includes inactive products with qualifying historical sales.
-- Reuses v_saleline + v_sales_summary; no price-selection logic is duplicated.
-- salesAmount is partial for missing-price lines; missingPriceLineCount exposes them.
WITH params AS (
    SELECT date(:start_date) AS start_date,
           date(:end_date) AS end_date,
           :top_n AS top_n
), product_totals AS (
    SELECT
        l.prodCode,
        p.description,
        p.status AS productStatus,
        SUM(l.quantity) AS totalQuantity,
        ROUND(COALESCE(SUM(l.lineTotal), 0), 2) AS salesAmount,
        SUM(CASE WHEN l.isMissingPrice = 1 THEN 1 ELSE 0 END) AS missingPriceLineCount,
        COUNT(DISTINCT CASE WHEN l.isMissingPrice = 1 THEN l.transNo END) AS incompleteTransactionCount
    FROM v_sales_summary vs
    JOIN v_saleline l
      ON l.transNo = vs.transNo
     AND l.status = 'Active'
    LEFT JOIN PRODUCT p ON p.prodCode = l.prodCode
    CROSS JOIN params prm
    WHERE prm.start_date IS NOT NULL
      AND prm.end_date IS NOT NULL
      AND prm.start_date <= prm.end_date
      AND prm.top_n BETWEEN 1 AND 100
      AND vs.salesDate >= prm.start_date
      AND vs.salesDate < date(prm.end_date, '+1 day')
    GROUP BY l.prodCode, p.description, p.status
)
SELECT *
FROM product_totals
ORDER BY salesAmount DESC, prodCode ASC
LIMIT CASE WHEN :top_n BETWEEN 1 AND 100 THEN :top_n ELSE 0 END;
