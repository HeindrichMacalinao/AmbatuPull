-- S4-DBA-03 Report 3: Top Products (PostgreSQL 15+)
-- Bind $1=start_date, $2=end_date (DATE), $3=top_n (integer 1..100).
-- Includes soft-deleted products with qualifying historical sales.
WITH params AS (
    SELECT $1::date AS start_date, $2::date AS end_date, $3::integer AS top_n
), priced_lines AS (
    SELECT
        sd.transno,
        sd.prodcode,
        sd.quantity,
        p.description,
        CASE
            WHEN p.prodcode IS NULL THEN 'Unknown'
            WHEN COALESCE(p.is_deleted, false) THEN 'Inactive'
            ELSE 'Active'
        END AS product_status,
        COALESCE(sd.quantity * ph.unitprice, 0)::numeric AS line_total,
        (ph.prodcode IS NULL)::integer AS missing_price
    FROM public.sales s
    JOIN public.salesdetail sd
      ON sd.transno = s.transno AND NOT COALESCE(sd.is_deleted, false)
    LEFT JOIN public.product p ON p.prodcode = sd.prodcode
    LEFT JOIN LATERAL (
        SELECT h.prodcode, h.unitprice
        FROM public.pricehist h
        WHERE h.prodcode = sd.prodcode
          AND NOT COALESCE(h.is_deleted, false)
          AND h.effdate <= s.salesdate
        ORDER BY h.effdate DESC
        LIMIT 1
    ) ph ON TRUE
    CROSS JOIN params prm
    WHERE prm.start_date IS NOT NULL AND prm.end_date IS NOT NULL
      AND prm.start_date <= prm.end_date AND prm.top_n BETWEEN 1 AND 100
      AND NOT COALESCE(s.is_deleted, false)
      AND s.salesdate BETWEEN prm.start_date AND prm.end_date
), product_totals AS (
    SELECT
        prodcode AS "prodCode", description,
        product_status AS "productStatus",
        SUM(quantity) AS "totalQuantity",
        ROUND(COALESCE(SUM(line_total), 0), 2) AS "salesAmount",
        SUM(missing_price)::bigint AS "missingPriceLineCount",
        COUNT(DISTINCT transno) FILTER (WHERE missing_price = 1)::bigint AS "incompleteTransactionCount"
    FROM priced_lines
    GROUP BY prodcode, description, product_status
)
SELECT * FROM product_totals
ORDER BY "salesAmount" DESC, "prodCode" ASC
LIMIT CASE WHEN $3::integer BETWEEN 1 AND 100 THEN $3::integer ELSE 0 END;
