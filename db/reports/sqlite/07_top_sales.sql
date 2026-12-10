-- S4-DBA-03 Report 7: Top Sales Transactions (SQLite)
-- Bind :start_date, :end_date as ISO-8601 YYYY-MM-DD; :top_n as integer 1..100.
-- Includes active sales with zero active lines and sales with no customer where schema permits.
-- transactionTotal is partial when hasMissingPrice=1; no missing-price sale is hidden.
WITH params AS (
    SELECT CASE
        WHEN typeof(:top_n) = 'integer' AND :top_n BETWEEN 1 AND 100 THEN :top_n
        ELSE 0
    END AS top_n
), eligible_sales AS MATERIALIZED (
    SELECT transNo, salesDate, custNo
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
), sales_totals AS (
    SELECT
        es.transNo,
        es.salesDate,
        es.custNo,
        COUNT(pl.prodCode) AS totalLines,
        COALESCE(SUM(CASE WHEN pl.prodCode IS NOT NULL AND pl.unitPrice IS NULL THEN 1 ELSE 0 END), 0) AS missingPriceCount,
        CASE
            WHEN COALESCE(SUM(CASE WHEN pl.prodCode IS NOT NULL AND pl.unitPrice IS NULL THEN 1 ELSE 0 END), 0) > 0 THEN 1
            ELSE 0
        END AS hasMissingPrice,
        ROUND(COALESCE(SUM(pl.lineTotal), 0), 2) AS transactionTotal
    FROM eligible_sales es
    LEFT JOIN priced_lines pl ON pl.transNo = es.transNo
    GROUP BY es.transNo, es.salesDate, es.custNo
)
SELECT
    st.transNo,
    st.salesDate,
    st.custNo,
    CASE WHEN st.custNo IS NULL THEN 'Unassigned' ELSE c.custName END AS customerName,
    CASE WHEN st.custNo IS NULL THEN 1 ELSE 0 END AS isUnassignedCustomer,
    st.totalLines,
    st.transactionTotal AS salesAmount,
    st.missingPriceCount,
    st.hasMissingPrice
FROM sales_totals st
LEFT JOIN CUSTOMER c ON c.custNo = st.custNo
CROSS JOIN params p
WHERE p.top_n > 0
ORDER BY st.transactionTotal DESC, st.transNo ASC
LIMIT (SELECT top_n FROM params);
