-- S4-DBA-03 Report 7: Top Sales Transactions (PostgreSQL 15+)
-- Bind $1=start_date, $2=end_date (DATE), $3=top_n (integer 1..100).
-- Includes zero-line sales and sales with no customer; amounts are partial when prices are missing.
WITH params AS (
    SELECT $1::date AS start_date, $2::date AS end_date, $3::integer AS top_n
), sale_lines AS (
    SELECT
        s.transno,
        s.salesdate,
        s.custno,
        sd.transno AS detail_transno,
        COALESCE(sd.quantity * ph.unitprice, 0)::numeric AS line_total,
        (sd.transno IS NOT NULL AND ph.prodcode IS NULL)::integer AS missing_price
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
)
SELECT
    sl.transno AS "transNo", sl.salesdate AS "salesDate", sl.custno AS "custNo",
    CASE WHEN sl.custno IS NULL THEN 'Unassigned' ELSE c.custname END AS "customerName",
    (sl.custno IS NULL) AS "isUnassignedCustomer",
    COUNT(sl.detail_transno)::bigint AS "totalLines",
    ROUND(COALESCE(SUM(sl.line_total), 0), 2) AS "salesAmount",
    SUM(sl.missing_price)::bigint AS "missingPriceCount",
    (SUM(sl.missing_price) > 0) AS "hasMissingPrice"
FROM sale_lines sl
LEFT JOIN public.customer c ON c.custno = sl.custno
GROUP BY sl.transno, sl.salesdate, sl.custno, c.custname
ORDER BY "salesAmount" DESC, "transNo" ASC
LIMIT CASE WHEN $3::integer BETWEEN 1 AND 100 THEN $3::integer ELSE 0 END;
