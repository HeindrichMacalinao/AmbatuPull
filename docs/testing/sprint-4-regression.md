# Sprint 4 Full-System Regression Test Log

**Task:** S4-TST-05
**Issue:** #259
**Role:** Test Engineer

## Coverage

The regression command discovers and runs every `*.test.js` and `*.test.cjs` file under `tests/`. This avoids a manually maintained list and ensures newly added module suites are included automatically.

| Core module | Regression coverage | Representative suites |
|---|---|---|
| Authentication and user management | Registration, password hashing/reset, login/session/logout, blocking, rights and roles, last-Superadmin safeguards, and audit events | `auth-flow.test.js`, `password-reset.test.js`, `user-management.test.js`, `rights-api.test.js`, `superadmin-governance.test.js`, `s2-tst-05-sprint1-regression.test.cjs` |
| Customers | CRUD, search/list, permission enforcement, audit stamps, soft delete/restore, and preservation of related records | `customer-crud.test.js`, `customer-list-api.test.js`, `customer-delete-restore.test.js`, `s2-tst-03-soft-delete-restore-acceptance.test.cjs` |
| Products and pricing | CRUD/list, grants, effective-date price resolution/history, duplicate price rejection, and soft delete/restore | `product-crud.test.js`, `product-list-api.test.js`, `current-product-price.test.cjs`, `price-history.test.js`, `product-delete-restore.test.js`, `s2-tst-02-product-price-acceptance.test.cjs` |
| Human Resources | Employee, job, and department operations; job history and effective-date lookups; permissions; and salary privacy | `employee-crud.test.js`, `hr-employees-list.test.js`, `hr-employees-mutation.test.js`, `hr-jobs-mutation.test.js`, `hr-departments.test.js`, `job-history.test.js`, `hr-privacy-guards.test.js` |
| Sales and payments | Sale headers/details, historical pricing, delete/restore, payment ledger, transaction/customer balances, and permissions | `sales-header.test.js`, `sales-details.test.js`, `sales-delete-restore.test.js`, `sales-payments.test.js`, `payments.test.js`, `sales-balance.test.js` |
| Reports and audit | Seven BI report contracts, filter/Top N validation, mathematical consistency, report access, and audit-log retrieval/optimization | `reports-part1.test.js`, `reports-part2.test.js`, `reports-security.test.cjs`, `s4_dba03_report_params.test.cjs`, `admin-audit-log.test.js`, `audit-log-optimization.test.cjs` |

Additional shared regression coverage includes navigation RBAC, permission matrices, smoke contracts, dashboard behavior, and application fixes. `npm test` also runs the repository's Python schema, fixture, migration, and contract verifiers before invoking the full Node test discovery command.

## Execution

Run all discovered Node integration/unit tests:

```powershell
npm run test:regression
```

The regression script uses Node's cross-platform glob support to run every `*.test.js` and `*.test.cjs` suite. Run the complete project test pipeline, including Python verifiers:

```powershell
npm test
```

The live-server auth and smoke cases skip when `BASE_URL` is unset; those require a separately provisioned application and credentials and are not represented as live end-to-end passes.

## Results

- `npm run test:regression` — passed locally: 348 tests, 333 passed, 15 skipped (live-server cases), 0 failed.
- `npm test` — passed in GitHub Actions run `48694216987`.
- Local `npm test` — blocked before tests start because Python is unavailable in this Windows environment.
- Manual live-system regression — not run; no separate production-like environment was provisioned.
