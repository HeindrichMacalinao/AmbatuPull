-- S4-DBA-03 Report 7: Top Sales Transactions (SQLite)
-- Bind :start_date, :end_date as ISO-8601 YYYY-MM-DD; :top_n as integer 1..100.
-- Includes active sales with zero active lines and sales with no customer where schema permits.
-- transactionTotal is partial when hasMissingPrice=1; no missing-price sale is hidden.
WITH params AS (
    SELECT date(:start_date) AS start_date,
           date(:end_date) AS end_date,
           :top_n AS top_n
)
SELECT
    vs.transNo,
    vs.salesDate,
    vs.custNo,
    CASE WHEN vs.custNo IS NULL THEN 'Unassigned' ELSE c.custName END AS customerName,
    CASE WHEN vs.custNo IS NULL THEN 1 ELSE 0 END AS isUnassignedCustomer,
    vs.totalLines,
    vs.transactionTotal AS salesAmount,
    vs.missingPriceCount,
    vs.hasMissingPrice
FROM v_sales_summary vs
LEFT JOIN CUSTOMER c ON c.custNo = vs.custNo
CROSS JOIN params p
WHERE p.start_date IS NOT NULL
  AND p.end_date IS NOT NULL
  AND p.start_date <= p.end_date
  AND p.top_n BETWEEN 1 AND 100
  AND vs.salesDate >= p.start_date
  AND vs.salesDate < date(p.end_date, '+1 day')
ORDER BY vs.transactionTotal DESC, vs.transNo ASC
LIMIT CASE WHEN :top_n BETWEEN 1 AND 100 THEN :top_n ELSE 0 END;
