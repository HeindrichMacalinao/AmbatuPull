# Sales Header and Line Item Test Results

**Task:** S4-TST-01
**Issue:** #255
**Role:** Test Engineer

## Coverage

`tests/sales.test.js` exercises the HTTP API with an isolated stateful database-pool test double:

- Generated `TR` transaction numbers increment from the latest transaction and ignore a forged `transNo` in the request body.
- Unknown and inactive customers or salespeople are rejected before a header is inserted.
- Historical line prices are selected by `salesDate`: before an effective date, on the effective date, and afterward. Inactive price rows and future price changes are ignored.
- A later catalog price does not retroactively reprice a sale. A sale predating all eligible prices cannot receive a line item.
- Lines can be added, quantity-edited, and soft-deleted. Returned line totals and sale totals recalculate as `quantity * unitPrice`, with inactive lines excluded from the active transaction total.

Existing focused coverage in `tests/sales-header.test.js`, `tests/sales-details.test.js`, and `tests/sales-balance.test.js` is also included in the repository test command.

## Verification

Focused command:

```powershell
node --test --test-reporter=spec tests/sales.test.js tests/sales-header.test.js tests/sales-details.test.js tests/sales-balance.test.js
```

| Check | Result |
|---|---|
| Focused Sales header/detail/balance suites | Passed: 12 tests, 0 failures |
| `npm test` on this Windows host | Blocked before Python verification or Node tests because the `python` command is unavailable. |
| `npm test` in GitHub Actions `verify` (run `48573575204`) | Passed, including repository tests, Next.js build, schema/fixture validation, and migration checks. |
| Live database/manual UI testing | Not run; integration coverage uses an isolated database-pool test double. |
| `git diff --check` | Passed. |

No production code or database schema was changed.
