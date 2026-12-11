# Sprint 4 Final QA Sign-Off

**Task:** S4-TST-06
**Issue:** #260
**Review date:** 2026-12-11
**Disposition:** Conditional QA sign-off; production readiness is not approved.

## Defect triage

| Triage item | Finding |
|---|---|
| Open issues labeled `bug` | 0 found in the repository issue tracker. |
| Open issues explicitly labeled severity Critical/High | 0 found. The repository uses `priority:` labels for sprint work, not defect-severity labels. |
| Open Critical/High priority work | #235 (project retrospective), #257 (BI report tests), #258 (end-to-end workflow), #259 (full regression), and #260 (this sign-off). These are project deliverables, not filed product defects. |
| Sprint 4 test PRs | #296, #297, and #298 remain open and unmerged. Their latest reported CI runs passed; see verification below. |
| Historical customer role-header finding | The Sprint 2 performance review identified caller-controlled `x-user-role` as a potential exposure. Current `src/proxy.ts` authenticates every non-public API request and overwrites `x-user-id`, `x-user-role`, and `x-user-email` from the authenticated user. `tests/next-application-fixes.test.cjs` checks this proxy contract. Live deployment behavior has not been verified. |
| Remaining security/environment evidence | Deployed PostgreSQL grants/RLS and production authorization behavior have not been independently verified. No staging/production database was accessed. |

No open defect issue was found, but an empty defect queue is not proof of production readiness. Open priority work, skipped live tests, and unverified deployment controls remain distinct release concerns.

## Regression results

The broadest available Sprint 4 regression run was executed against the full test-file globs:

```powershell
node --test --test-reporter=spec "tests/**/*.test.js" "tests/**/*.test.cjs"
```

**Passed:** 333; **failed:** 0; **skipped:** 15; **total:** 348. All 333 executed tests passed (100%); 15 live-server cases were skipped because `BASE_URL` was not configured. Skipped tests are not counted as passes. This run was executed on the full-regression PR branch; the test changes remain unmerged.

Additional Sprint 4 evidence:

| Scope | Result |
|---|---|
| #257 BI report tests, PR #296 | Focused suite passed locally: 3/3. Latest CI run `48695323675` passed. |
| #258 end-to-end workflow, PR #297 | Focused suite passed locally: 1/1. CI run `48692755674` passed. |
| #259 full regression suite, PR #298 | 348 total, 333 passed, 15 skipped, 0 failed. CI run `48694456678` passed. |
| Main-branch CI baseline | CI run `48638678301` passed. |
| Local `npm test` on Windows | Blocked before Python verification: `python` was unavailable (exit code 9009). |
| Live smoke/manual acceptance | Not run; no live application/test environment was configured. |
| Code coverage | Not measured; no coverage command/configuration was found. |

The separate focused-test counts are not added to the 348-test suite because they were run on different pull request branches and may overlap.

## Performance evidence

Available measurements are local SQLite diagnostics, not production benchmarks:

| Evidence | Measurement | Limitation |
|---|---|---|
| Sprint 2 customer search | Synthetic in-memory dataset (12,082 customers, 4,057 products, 48,079 price-history rows): active customer substring query median 4.476 ms, p95 4.966 ms. | Warm-cache, single-process diagnostic; excludes HTTP latency, concurrency, and production data distribution. |
| Sprint 3 HR batch query | Synthetic SQLite dataset (10,000 employees, 100,000 job-history rows): batch active-employee career query median 120.475 ms, p95 125.136 ms for 9,499 rows, above the documented 50 ms target. | Local SQLite only; query returns thousands of rows. A representative deployment benchmark and follow-up optimization remain outstanding. |
| PostgreSQL/Supabase | No production or staging timings/plans available. | PostgreSQL was not runtime-profiled and no remote database was accessed. |

The Sprint 2 candidate covering index was measured only in a disposable in-memory database; it was not a production change. Sprint 4 report tests validate report results/query behavior but do not provide end-to-end performance measurements.

## Release gates and disposition

Automated CI evidence is positive, and no open defect-labeled issue was found. This report does **not** certify production readiness. Before production approval:

1. Review and merge the open Sprint 4 test PRs (#296, #297, and #298), then close their corresponding work issues after verifying the merged result.
2. Run the skipped HTTP smoke cases and manual acceptance against a live environment.
3. Verify deployed authorization, database grants/RLS, and PostgreSQL behavior in an approved staging environment.
4. Investigate the Sprint 3 batch-query miss and benchmark representative workloads against the documented target.

Accordingly, the QA disposition is **conditional**. Release approval remains withheld until these gates are completed and evidenced.
