-- S4-DBA-03 Report 3: Top Products (PostgreSQL 15+)
-- Bind $1=start_date, $2=end_date (DATE), $3=top_n (integer 1..100).
-- Includes inactive products with qualifying historical sales. Reuses both S4-DBA-01 views.
-- salesAmount is partial for missing-price lines; missingPriceLineCount exposes them.
WITH params AS (
    SELECT $1::date AS start_date, $2::date AS end_date, $3::integer AS top_n
), product_totals AS (
    SELECT
        l."prodCode", p."description", p."status" AS "productStatus",
        SUM(l."quantity") AS "totalQuantity",
        ROUND(COALESCE(SUM(l."lineTotal"), 0)::numeric, 2) AS "salesAmount",
        SUM(CASE WHEN l."isMissingPrice" THEN 1 ELSE 0 END)::bigint AS "missingPriceLineCount",
        COUNT(DISTINCT CASE WHEN l."isMissingPrice" THEN l."transNo" END)::bigint AS "incompleteTransactionCount"
    FROM public.v_sales_summary vs
    JOIN public.v_saleline l ON l."transNo" = vs."transNo" AND l."status" = 'Active'
    LEFT JOIN public."PRODUCT" p ON p."prodCode" = l."prodCode"
    CROSS JOIN params prm
    WHERE prm.start_date IS NOT NULL AND prm.end_date IS NOT NULL
      AND prm.start_date <= prm.end_date AND prm.top_n BETWEEN 1 AND 100
      AND vs."salesDate" >= prm.start_date
      AND vs."salesDate" < (prm.end_date + INTERVAL '1 day')
    GROUP BY l."prodCode", p."description", p."status"
)
SELECT * FROM product_totals
ORDER BY "salesAmount" DESC, "prodCode" ASC
LIMIT CASE WHEN $3::integer BETWEEN 1 AND 100 THEN $3::integer ELSE 0 END;
