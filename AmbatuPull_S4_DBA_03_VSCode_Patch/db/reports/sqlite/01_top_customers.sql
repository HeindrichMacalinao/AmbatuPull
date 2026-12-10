-- S4-DBA-03 Report 1: Top Customers (SQLite)
-- Bind :start_date, :end_date as ISO-8601 YYYY-MM-DD; :top_n as integer 1..100.
-- Includes inactive customers with qualifying historical sales and NULL custNo as Unassigned.
-- Uses v_sales_summary: active SALES, active SALESDETAIL lines, historical PRICEHIST line totals.
-- Amounts are partial where missingPriceLineCount > 0; never treat them as complete.
WITH params AS (
    SELECT date(:start_date) AS start_date,
           date(:end_date) AS end_date,
           :top_n AS top_n
), customer_totals AS (
    SELECT
        vs.custNo,
        CASE WHEN vs.custNo IS NULL THEN 'Unassigned' ELSE c.custName END AS customerName,
        c.status AS customerStatus,
        CASE WHEN vs.custNo IS NULL THEN 1 ELSE 0 END AS isUnassignedCustomer,
        COUNT(*) AS transactionCount,
        ROUND(SUM(vs.transactionTotal), 2) AS salesAmount,
        SUM(vs.missingPriceCount) AS missingPriceLineCount,
        SUM(CASE WHEN vs.hasMissingPrice = 1 THEN 1 ELSE 0 END) AS incompleteTransactionCount
    FROM v_sales_summary vs
    LEFT JOIN CUSTOMER c ON c.custNo = vs.custNo
    CROSS JOIN params p
    WHERE p.start_date IS NOT NULL
      AND p.end_date IS NOT NULL
      AND p.start_date <= p.end_date
      AND p.top_n BETWEEN 1 AND 100
      AND vs.salesDate >= p.start_date
      AND vs.salesDate < date(p.end_date, '+1 day')
    GROUP BY vs.custNo, c.custName, c.status
)
SELECT *
FROM customer_totals
ORDER BY salesAmount DESC,
         isUnassignedCustomer ASC,
         custNo ASC
LIMIT CASE WHEN :top_n BETWEEN 1 AND 100 THEN :top_n ELSE 0 END;
