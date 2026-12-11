# Payment Ledger and Balance Test Results

**Task:** S4-TST-02
**Issue:** #256
**Role:** Test Engineer

## Coverage

`tests/payments.test.js` exercises payment recording and balance endpoints over Express with an isolated stateful pool test double:

- Rejects zero and negative amounts, malformed calendar dates, duplicate `ORNo`, and payments larger than the current outstanding balance. Rejected requests do not add ledger entries.
- Records multiple partial payments as separate entries and verifies that the transaction balance updates after each payment until it reaches exactly `0.00`.
- Reads the payment ledger in date order and confirms the running paid total matches the active entries.
- Derives the fixture invoice total from sale lines and the active historical price effective on the sale date.

Existing focused coverage in `tests/sales-payments.test.js` and `tests/sales-balance.test.js` exercises payment rights, payment history visibility, and transaction/customer balance APIs. These suites are included in `npm test` with the new payment tests.

## Verification

Focused command:

```powershell
node --test --test-reporter=spec tests/sales.test.js tests/sales-header.test.js tests/sales-details.test.js tests/sales-balance.test.js tests/sales-payments.test.js tests/payments.test.js
```

| Check | Result |
|---|---|
| Focused Sales and payment suites | Passed: 17 tests, 0 failures, 0 skipped |
| `npm test` on this Windows host | Blocked before Python verification or Node tests because the `python` command is unavailable. |
| `npm test` in GitHub Actions `verify` (run `48638507829`) | Passed, including repository tests, Next.js build, schema/fixture validation, and migration checks. |
| Live database/manual UI testing | Not run; integration coverage uses an isolated stateful pool test double. |
| `git diff --check` | Passed. |

No production code or database schema was changed.
