# S4-DBA-03 Verification Results

Date: 2026-12-10

## Executed locally

### 1. SQLite report integration

Command:

```bash
python3 -B tests/verify_s4_dba03_reports.py
```

Result: **PASS** on the main SQLite migration-runner schema and the historical SQLite schema.

Verified:

- All seven SQLite report SQL files execute on both SQLite schema variants.
- All-row reconciliation: Top Customers = Top Products = Active Sales = **112.00** for the test date range.
- Historical prices before/on/after a price change are selected correctly.
- Inactive and future price rows are ignored.
- Inactive customer and product remain in historical reports.
- Missing-price lines remain NULL, partial totals remain visible, and missing-price flags/counts are exposed.
- Inactive sales and inactive detail lines are excluded.
- A sale with no active lines remains in the summary with a zero total.
- A sale with NULL customer is flagged as Unassigned in the historical SQLite schema, where `SALES.custNo` permits NULL.
- Active Employees excludes inactive soft-deleted and separated employees; All Employees includes them.
- Employee with no history is retained by the LEFT JOIN.
- Top N returns exactly N rows and uses stable tie-breakers.
- Inclusive single-day date boundary, an end-date `23:59:59` timestamp, and reversed range behavior.
- Top N values 0, -1, 101, fractional values, exponent notation, whitespace, and leading-zero strings fail closed in all three SQL templates; the application validator also rejects non-canonical values.
- A NULL as-of date returns no rows from the Product Master List query.
- Reports 1, 3, and 7 use the active sales date-range index on a representative 50,000-row SQLite fixture and avoid materializing all `v_saleline` rows.
- `SALES` has no stored total column.
- No duplicate `(prodCode, effDate)` PRICEHIST pairs in the test data.
- Foreign-key and SQLite integrity checks pass.
- SQLite index migrations pass up/down/up on both schema variants.
- SQL verification fixture rows are rolled back; no fixture rows remain.

### 2. Parameter validation

Command:

```bash
node --test tests/s4_dba03_report_params.test.cjs
```

Result: **PASS — 4 tests, 0 failures.** Coverage includes year-zero date rejection and strict Top N input forms.

### 3. SQL verification script

`db/verify/verify_reports_consistency.sql` was executed against an in-memory SQLite database after applying the prerequisite migrations. All CHECK assertions passed. After its final ROLLBACK, the `RPT-%` fixture count was **0** and the temporary assertion table was absent.

### 4. Main SQLite migration runner

The new `migrations/014_executive_bi_report_indexes.sql` was tested with the repository's Node SQLite migration runner in an isolated disposable database containing the base schema and this migration only:

- `up` — PASS
- `down` — PASS
- `up` again — PASS

The historical SQLite migration `db/migrations/015_executive_bi_report_indexes.sql` also passed up/down/up using SQLite.

## Not executed / blockers

### PostgreSQL

Not executed: no local PostgreSQL client/server or authorized disposable Supabase/PostgreSQL environment was available.

More importantly, the supplied PostgreSQL base schema snapshot is incompatible with the S4-DBA-01 PostgreSQL view contract. The base migration has `SALES.saleNo` / `saleDate` and `SALESDETAIL.unitPrice`; S4-DBA-01's PostgreSQL views expect `SALES.transNo` / `salesDate` and `SALESDETAIL.quantity`, with price derived from PRICEHIST. The S4-DBA-03 PostgreSQL index migration and verification script intentionally fail fast until this schema mismatch is resolved. No PostgreSQL success is claimed.

### Other

- `npm test` — **PASS**, 205 passed, 0 failed, 15 skipped. The focused SQLite report suite and Node parameter tests above also passed.
- The Student Guide §3.7 and Figures 28–34 were not supplied, so figure-specific column labels and sorting could not be checked.
- No production database was accessed or modified.
- GitHub branch and pull request status are managed separately from these local verification results.
