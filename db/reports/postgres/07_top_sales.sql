-- S4-DBA-03 Report 7: Top Sales Transactions (PostgreSQL 15+)
-- Bind $1=start_date, $2=end_date (DATE), $3=top_n (integer 1..100).
-- Includes zero-line sales and sales with no customer where schema permits.
-- transactionTotal is partial when hasMissingPrice=true.
WITH params AS (
    SELECT $1::date AS start_date, $2::date AS end_date, $3::integer AS top_n
)
SELECT
    vs."transNo", vs."salesDate", vs."custNo",
    CASE WHEN vs."custNo" IS NULL THEN 'Unassigned' ELSE c."custName" END AS "customerName",
    (vs."custNo" IS NULL) AS "isUnassignedCustomer",
    vs."totalLines", vs."transactionTotal" AS "salesAmount",
    vs."missingPriceCount", vs."hasMissingPrice"
FROM public.v_sales_summary vs
LEFT JOIN public."CUSTOMER" c ON c."custNo" = vs."custNo"
CROSS JOIN params p
WHERE p.start_date IS NOT NULL AND p.end_date IS NOT NULL
  AND p.start_date <= p.end_date AND p.top_n BETWEEN 1 AND 100
  AND vs."salesDate" >= p.start_date
  AND vs."salesDate" < (p.end_date + INTERVAL '1 day')
ORDER BY vs."transactionTotal" DESC, vs."transNo" ASC
LIMIT CASE WHEN $3::integer BETWEEN 1 AND 100 THEN $3::integer ELSE 0 END;
