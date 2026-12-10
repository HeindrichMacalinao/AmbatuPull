-- S4-DBA-03 Report 1: Top Customers (PostgreSQL 15+)
-- Bind $1=start_date, $2=end_date (DATE), $3=top_n (integer 1..100).
-- Includes inactive customers with qualifying historical sales and NULL custNo as Unassigned.
-- Uses security-invoker v_sales_summary; no line-pricing logic is duplicated.
WITH params AS (
    SELECT $1::date AS start_date, $2::date AS end_date, $3::integer AS top_n
), customer_totals AS (
    SELECT
        vs."custNo",
        CASE WHEN vs."custNo" IS NULL THEN 'Unassigned' ELSE c."custName" END AS "customerName",
        c."status" AS "customerStatus",
        (vs."custNo" IS NULL) AS "isUnassignedCustomer",
        COUNT(*)::bigint AS "transactionCount",
        ROUND(SUM(vs."transactionTotal")::numeric, 2) AS "salesAmount",
        SUM(vs."missingPriceCount")::bigint AS "missingPriceLineCount",
        SUM(CASE WHEN vs."hasMissingPrice" THEN 1 ELSE 0 END)::bigint AS "incompleteTransactionCount"
    FROM public.v_sales_summary vs
    LEFT JOIN public."CUSTOMER" c ON c."custNo" = vs."custNo"
    CROSS JOIN params p
    WHERE p.start_date IS NOT NULL AND p.end_date IS NOT NULL
      AND p.start_date <= p.end_date AND p.top_n BETWEEN 1 AND 100
      AND vs."salesDate" >= p.start_date
      AND vs."salesDate" < (p.end_date + INTERVAL '1 day')
    GROUP BY vs."custNo", c."custName", c."status"
)
SELECT * FROM customer_totals
ORDER BY "salesAmount" DESC, "isUnassignedCustomer" ASC, "custNo" ASC
LIMIT CASE WHEN $3::integer BETWEEN 1 AND 100 THEN $3::integer ELSE 0 END;
