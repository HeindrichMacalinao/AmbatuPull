# S4-TST-04 End-to-End Workflow Test Results

## Scope

Automated the HTTP journey through registration, login, Superadmin rights approval, a pre-approval authorization denial, customer/employee selection, sale creation, historical price resolution, payment, balance verification, and Top Sales/Top Customers reporting. The in-process query adapter keeps all test records isolated; no application database or external service is modified.

## Verification

- `npm run test:e2e-workflow` — passed; 1 test, 0 failures.
- `git diff --check` — passed.
- `npm test` — passed in GitHub Actions run `48692643267`.
- Local `npm test` — blocked before tests start because the first verifier requires Python, which is unavailable in this Windows environment.
