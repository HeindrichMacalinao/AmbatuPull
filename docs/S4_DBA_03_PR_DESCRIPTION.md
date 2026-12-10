## Description

Implements seven parameterized executive BI SQL reports for Hope, Inc. ERP across SQLite and PostgreSQL query dialects. The reports reuse the S4-DBA-01 `v_saleline` and `v_sales_summary` views so historical pricing, active-sale filtering, active-line filtering, and missing-price behavior remain consistent.

### Related Issue & Role

- **Task ID:** S4-DBA-03
- **Priority:** Critical
- **Role:** SecDev / Database Developer

### Reports Added

1. Top Customers — date range and exact Top N.
2. Product Master List — Active products and latest Active price effective on/before the supplied business date.
3. Top Products — quantity and sales amount by product, date range and exact Top N.
4. Active Employees — status Active and no separation date.
5. All Employees — includes inactive and separated employees.
6. Employee Job History — selected employee's job/salary progression, including employees with no history.
7. Top Sales — largest active transactions in a date range, exact Top N.

### Changes Introduced

- Added 14 report query templates: seven SQLite and seven PostgreSQL.
- Added parameter validation for ISO dates, inclusive date ranges, employee numbers, and Top N (1–100).
- Added SQLite main-runner, historical SQLite, and guarded PostgreSQL index migrations with rollback scripts.
- Added consistency verification for Top Customers, Top Products, and active sales totals across all rows before Top N.
- Added missing-price counts/flags and unassigned-customer flags to applicable sales reports.
- Reused existing S3-DBA-01 job-history index and S4-DBA-01 sales views.
- Added documentation for report parameters, authorization, RLS, index trade-offs, and schema limitations.

### Security Notes

- All report inputs are bound parameters; no request values are interpolated into SQL.
- No new application rights, broad grants, or RLS bypasses are introduced.
- Report 6 exposes salary and must be gated by `jobhistory.view` or Superadmin.
- Do not execute user-facing reports with Supabase `service_role`; retain invoker/RLS behavior.
- Employee list queries omit DOB, gender, and salary.

### Verification

- [x] SQLite integration tests (see `docs/S4_DBA_03_VERIFICATION.md`).
- [x] Parameter validation tests.
- [x] SQLite migration up/down/up checks.
- [x] Reconciliation check uses all rows before Top N.
- [ ] PostgreSQL runtime verification — blocked until the supplied PostgreSQL core schema is aligned with S4-DBA-01's `transNo` / `salesDate` / `SALESDETAIL.quantity` view contract.
- [ ] Student Guide §3.7 / Figures 28–34 visual-column alignment — source pages were not supplied.
- [ ] Full project regression suite (`npm test`).
- [ ] Teammate review and approval.

### Risks

- Missing-price amounts are partial; consumers must display their warning fields.
- Indexes add storage and write overhead.
- The current PostgreSQL schema snapshot is incompatible with the supplied S4-DBA-01 PostgreSQL views. The PostgreSQL index migration intentionally fails fast rather than inventing a column mapping.
