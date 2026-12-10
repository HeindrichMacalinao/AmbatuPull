# S4-DBA-03 — Analytical Report SQL Queries

## Scope

Implements seven executive BI report query templates for SQLite and PostgreSQL, adds targeted indexes, validates report parameters, and verifies that customer, product, and active-sales totals reconcile before Top N limiting.

## Decisions applied

- Historical inactive customers/products are retained in historical sales reports; Product Master List is Active-only.
- Active Employees means `status='Active'` and no separation date; soft-deleted employees are excluded.
- Top N is exact, stable, and capped at 100.
- Report date parameters reject year 0000; the product master report returns no rows when its required as-of date is NULL.
- Top N accepts only integer numbers or canonical integer strings; SQL templates also fail closed for non-integer SQLite bindings.
- Missing-price sales contribute known line amounts only and carry missing-price counts/flags.
- Date range endpoints are inclusive; reversed ranges are rejected by the parameter validator.
- Sales/finance, product/catalog, and HR reports use separate least-privilege authorization gates. Salary history requires `jobhistory.view` or Superadmin.

## Files

- Seven SQLite report templates: `db/reports/sqlite/01_...sql` through `07_...sql`.
- Seven PostgreSQL report templates: `db/reports/postgres/01_...sql` through `07_...sql`.
- Parameter validator: `src/db/reportParams.cjs`.
- Validator tests: `tests/s4_dba03_report_params.test.cjs`.
- SQLite runner migration: `migrations/014_executive_bi_report_indexes.sql` and `.down.sql`.
- Historical SQLite migration: `db/migrations/015_executive_bi_report_indexes.sql` and `.down.sql`.
- PostgreSQL migration: `supabase/migrations/20261210_016_executive_bi_report_indexes.sql` and rollback in `supabase/rollback/`.
- Verification: `db/verify/verify_reports_consistency.sql`, Python integration test, and PostgreSQL preflight/fixture.

## Reconciliation logic

Reports 1, 3, and 7 use Active SALES, Active SALESDETAIL lines, and the same latest-Active-PRICEHIST-on-or-before-sale-date rule as S4-DBA-01. SQLite filters the date range from `SALES` first using the partial date index, then calculates line prices once for eligible sales; it does not materialize the full `v_saleline` view for these reports. PostgreSQL continues to use the S4-DBA-01 security-invoker views. Missing-price lines remain NULL and are surfaced through counts/flags. The approved partial-total behavior is preserved consistently across all three reports. `v_sales_balance` is intentionally not used because payment and balance data are not part of the seven sales BI totals. Report 6 returns the full employee history; if the UI needs a single current/as-of position card, reuse `src/db/employeePositionAsOf.cjs` and its existing salary permission contract.

The consistency check aggregates every row before Top N. It does not compare limited report output, because Top N subsets cannot reconcile by design.

## Security

- All user-supplied dates, Top N values, and employee numbers are bound parameters.
- `src/db/reportParams.cjs` validates date syntax/calendar validity, start/end ordering, Top N (1–100), and employee number length.
- No SQL grants, RLS policies, new application rights, or broad table access are added.
- PostgreSQL report 1/3/7 read the S4-DBA-01 security-invoker views. The calling identity must retain RLS and table privileges; do not use `service_role` for user-facing access.
- Report 6 returns salary and must be gated by `jobhistory.view` or Superadmin on the server.
- Employee list projections omit birth date, gender, and salary.

## Index design

Added indexes support active date-range scans, active line joins, latest active PRICEHIST lookup, and active employee directory filtering. Reports 1, 3, and 7 first materialize eligible active sales directly from `SALES` with the inclusive date window, then calculate prices only for their active detail lines. This lets SQLite use the partial date/customer index without materializing the full `v_saleline` view. Report 6 reuses the S3-DBA-01 `(empNo, effDate, status)` index. The all-employees report remains a straightforward ordered scan; no speculative index is added.

## Compatibility and incomplete external evidence

The supplied PostgreSQL base schema snapshot has `SALES.saleNo` / `saleDate` and `SALESDETAIL.unitPrice`, while S4-DBA-01's PostgreSQL view migration expects `transNo` / `salesDate` and `SALESDETAIL.quantity`. This ticket does not silently reconcile those schemas. The PostgreSQL index migration fails fast if required S4-DBA-01 columns are absent. PostgreSQL report 1/3/7 and their verification remain blocked until the schema mismatch is resolved and the S4-DBA-01 views are deployed. Reports 4/5/6 use PostgreSQL `dateHired` / `dateSeparated`; Report 6 omits historical department because `JOBHISTORY.deptCode` is absent in the supplied PostgreSQL schema.

The Student Guide §3.7 and Figures 28–34 were not attached. Column selection and sort order follow only the ticket text; figure-specific formatting cannot be certified. Report 6 intentionally omits department columns in both dialects because the supplied PostgreSQL `JOBHISTORY` schema has no historical department field; SQLite-only department columns would make report shapes inconsistent.

## Risks / trade-offs

- Partial totals can be mistaken for complete sales unless consumers display `hasMissingPrice` and `missingPriceCount`.
- Current price is evaluated as of the supplied business date; caller must pass the correct local date.
- Indexes increase storage and write overhead.
- RLS only protects PostgreSQL callers when policies are enabled and callers do not use bypass roles.
- PostgreSQL runtime testing is pending schema alignment and an authorized disposable PostgreSQL environment.

## Verification status

SQLite integration test and parameter validation results are recorded in `docs/S4_DBA_03_VERIFICATION.md` after execution. PostgreSQL scripts are prepared but not claimed as executed.
