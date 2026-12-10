# S4-DBA-03 — Executive BI SQL Reports

Seven parameterized report queries are provided in two dialect folders:

- `db/reports/sqlite/` — SQLite 3, compatible with both the main migration-runner schema and the historical SQLite schema used by the project.
- `db/reports/postgres/` — PostgreSQL 15+ / Supabase, using quoted mixed-case identifiers and the S4-DBA-01 `v_saleline` / `v_sales_summary` views.

The SQL files are query templates, not stored procedures. Execute them from a trusted server-side data layer using bound parameters. Never concatenate request values into SQL.

## Report index

| # | File | Parameters | Behavior |
|---|---|---|---|
| 1 | `01_top_customers.sql` | `start_date`, `end_date`, `top_n` | Historical inactive customers remain visible; NULL customer is grouped as Unassigned. |
| 2 | `02_product_master_list.sql` | `as_of_date` | Active products only; latest Active price effective on or before the supplied business date. |
| 3 | `03_top_products.sql` | `start_date`, `end_date`, `top_n` | Historical inactive products remain visible; sums active lines from `v_saleline`. |
| 4 | `04_active_employees.sql` | none | Requires `status='Active'` and no separation date; soft-deleted employees are excluded. |
| 5 | `05_all_employees.sql` | none | Includes all employees, including inactive and separated employees. |
| 6 | `06_employee_job_history.sql` | `emp_no` | Full history including inactive history rows; LEFT JOIN preserves employee with no history. |
| 7 | `07_top_sales.sql` | `start_date`, `end_date`, `top_n` | Active sales, including zero-active-line sales and unassigned customer when schema permits. |

## Parameter contract

- `start_date`, `end_date`, `as_of_date`: ISO calendar date `YYYY-MM-DD`.
- Date ranges are inclusive. The query uses `salesDate >= start_date` and `salesDate < end_date + 1 day`, so a timestamp value later on the end date is included without wrapping the indexed column in a date function.
- Reject `start_date > end_date` before query execution.
- `top_n`: integer from 1 through 100 inclusive. Reject 0, negative, fractional, non-numeric, and values above 100 before query execution.
- `emp_no`: trimmed nonblank string, maximum 10 characters (matching the project schema).
- `as_of_date`: supply today's date in the application's business timezone (Asia/Manila for the deployed business context) rather than relying on a database server's timezone.
- PostgreSQL uses exact `numeric` arithmetic. SQLite `DECIMAL` columns have NUMERIC affinity rather than a strict fixed-point storage type; these reports reuse the S4-DBA-01 line totals and round to two decimal places. Moving SQLite money to integer minor units would require a separate schema/data migration and is not introduced here.
- `src/db/reportParams.cjs` validates the request parameters. Its return values must still be passed as bound parameters to the SQL driver.

SQLite binds named parameters (`:start_date`, `:end_date`, `:top_n`, `:as_of_date`, `:emp_no`). PostgreSQL binds positional parameters (`$1`, `$2`, `$3`).

## Reconciliation contract

Reports 1, 3, and 7 use the same base population and price rules:

1. `v_sales_summary` supplies Active SALES only and counts Active SALESDETAIL rows via its `LEFT JOIN` condition.
2. `v_saleline` supplies the historical price/line total selected by S4-DBA-01. Report 3 joins only active lines and active sales.
3. `transactionTotal` is the sum of available priced line totals. A missing-price line is not converted to a zero-priced line: the S4-DBA-01 view returns NULL for its line total and exposes `missingPriceCount` / `hasMissingPrice`.
4. Because the approved policy is partial totals, all three monetary reports include the known line amounts but expose missing-price counts/flags. Do not present a flagged amount as a complete total.
5. Reconciliation is performed over **all rows**, before Top N limiting: `SUM(Top Customers.salesAmount) = SUM(Top Products.salesAmount) = SUM(v_sales_summary.transactionTotal)` for the same date range, subject to the same active-sale/active-line and historical-price rules. The verification script tests this invariant.
6. Top N uses exactly N rows (or fewer if fewer rows exist), with stable secondary sort keys: customer (`custNo`, Unassigned last), product (`prodCode`), and sales (`transNo`). Ties at the cutoff are not expanded.

Inactive customers and products are not filtered from historical sales reports. Their status is returned for context. Product Master List remains Active-only.

## Security / access recommendation

These SQL files do not grant access or create new application rights. Keep report execution behind a server-side authorization check and bind all values.

- Reports 1, 3, and 7: existing sales/finance reporting read permission; Admin/Superadmin by default, with a specifically authorized sales/finance user grant where needed.
- Report 2: existing product/catalog read permission; Admin/Superadmin and authorized product-management users.
- Reports 4 and 5: HR employee-directory read permission; Admin/Superadmin and authorized HR users.
- Report 6: existing `jobhistory.view` permission or Superadmin only. Salary is sensitive. Do not expose the SQL or raw salary output to unauthenticated clients.

Do not invent or seed new `rights` rows as part of this database-only ticket. Map the conceptual report permissions to the actual rights catalogue during application integration. Do not use Supabase `service_role` for user-facing report requests because it bypasses RLS. PostgreSQL views from S4-DBA-01 must retain `security_invoker=true`; underlying table grants and RLS policies must be reviewed for the caller. This patch adds no broad table grants and does not weaken RLS.

## Indexes

The S4-DBA-03 migration adds:

- Active SALES date/customer/transaction index for the shared date-window population.
- Active SALESDETAIL transaction/product/quantity covering index for summary and product aggregation.
- PRICEHIST `(prodCode, status, effDate DESC)` access path for latest-active-price lookup; SQLite appends `unitPrice` to cover the projection, PostgreSQL uses `INCLUDE (unitPrice)`.
- Partial active employee directory index for `status='Active' AND separation_date IS NULL`.

The existing S3-DBA-01 `JOBHISTORY(empNo, effDate, status)` index is reused for Report 6. The full-history report intentionally includes inactive history rows and exposes their status. If the UI also needs a single current/as-of position card, reuse the existing `src/db/employeePositionAsOf.cjs` helper rather than duplicating its tie and salary-authorization rules. `v_sales_balance` is not used: payment and balance data are outside these seven report definitions and must not affect sales totals. No separate index is added for the unfiltered all-employees report because a full directory read is expected and the extra write/storage cost is not justified by this query shape. Top N aggregation still sorts grouped totals; an ordinary index cannot precompute dynamic date-range aggregates.

## Schema compatibility note — PostgreSQL deployment is blocked pending S4-DBA-01 alignment

The supplied repository snapshot's PostgreSQL core migration defines `SALES.saleNo` / `saleDate` and `SALESDETAIL.unitPrice`; the supplied S4-DBA-01 PostgreSQL view migration expects `SALES.transNo` / `salesDate` and `SALESDETAIL.quantity`, deriving price from `PRICEHIST`. The report 1/3/7 PostgreSQL SQL intentionally targets the S4-DBA-01 view contract and does not invent a mapping. The PostgreSQL index migration includes a fail-fast preflight and will refuse to run until the actual schema has the expected columns. Reports 4/5/6 use the actual PostgreSQL HR names `dateHired` / `dateSeparated`; Report 6 omits historical department because PostgreSQL `JOBHISTORY` has no `deptCode` in the supplied core schema.

The Student Guide §3.7 and Figures 28–34 were not included in the supplied files. The selected output columns therefore follow only the ticket's explicit report descriptions; exact figure-specific labels/order remain unverified.

## Verification

- SQLite: `python3 -B tests/verify_s4_dba03_reports.py`
- Parameter validation: `node --test tests/s4_dba03_report_params.test.cjs`
- SQL fixture verification: `db/verify/verify_reports_consistency.sql` (SQLite CLI; wraps all fixture writes in a transaction and ends with `ROLLBACK`).
- PostgreSQL preflight and rollback-only fixture: `supabase/verify/20261210_s4_dba03_reports_preflight_and_consistency.sql`. It must run only on a disposable PostgreSQL database after S4-DBA-01 schema alignment. It is not represented as executed in this workspace.

No production data is written by the test harness. The PostgreSQL fixture uses a transaction and rolls back. Do not run fixtures against production.
