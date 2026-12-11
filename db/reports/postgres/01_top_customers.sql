-- S4-DBA-03 Report 1: Top Customers (PostgreSQL 15+)
-- Bind $1=start_date, $2=end_date (DATE), $3=top_n (integer 1..100).
-- Uses the lowercase legacy Supabase relations and preserves historical customer names.
WITH params AS (
    SELECT $1::date AS start_date, $2::date AS end_date, $3::integer AS top_n
), sale_lines AS (
    SELECT
        s.transno,
        s.custno,
        CASE WHEN sd.transno IS NOT NULL AND ph.prodcode IS NULL THEN 1 ELSE 0 END AS missing_price,
        COALESCE(sd.quantity * ph.unitprice, 0)::numeric AS line_total
    FROM public.sales s
    LEFT JOIN public.salesdetail sd
      ON sd.transno = s.transno AND NOT COALESCE(sd.is_deleted, false)
    LEFT JOIN LATERAL (
        SELECT h.prodcode, h.unitprice
        FROM public.pricehist h
        WHERE h.prodcode = sd.prodcode
          AND NOT COALESCE(h.is_deleted, false)
          AND h.effdate <= s.salesdate
        ORDER BY h.effdate DESC
        LIMIT 1
    ) ph ON TRUE
    CROSS JOIN params p
    WHERE p.start_date IS NOT NULL AND p.end_date IS NOT NULL
      AND p.start_date <= p.end_date AND p.top_n BETWEEN 1 AND 100
      AND NOT COALESCE(s.is_deleted, false)
      AND s.salesdate BETWEEN p.start_date AND p.end_date
), customer_totals AS (
    SELECT
        l.custno AS "custNo",
        CASE WHEN l.custno IS NULL THEN 'Unassigned' ELSE c.custname END AS "customerName",
        (l.custno IS NULL) AS "isUnassignedCustomer",
        COUNT(DISTINCT l.transno)::bigint AS "transactionCount",
        ROUND(COALESCE(SUM(l.line_total), 0), 2) AS "salesAmount",
        SUM(l.missing_price)::bigint AS "missingPriceLineCount",
        COUNT(DISTINCT l.transno) FILTER (WHERE l.missing_price = 1)::bigint AS "incompleteTransactionCount"
    FROM sale_lines l
    LEFT JOIN public.customer c ON c.custno = l.custno
    GROUP BY l.custno, c.custname
)
SELECT * FROM customer_totals
ORDER BY "salesAmount" DESC, "isUnassignedCustomer" ASC, "custNo" ASC
LIMIT CASE WHEN $3::integer BETWEEN 1 AND 100 THEN $3::integer ELSE 0 END;
