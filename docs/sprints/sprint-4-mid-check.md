# Hope, Inc. ERP — Sprint 4 Mid-Sprint Check Notes & Impediment Log

**Sprint:** Sprint 4 (Weeks 7–8: Sales, Payments, Executive BI Reports & Final System Integration)  
**Checkpoint:** Day 5 Mid-Sprint Inspection  
**Facilitator:** Heindrich Himmler Macalinao (@HeindrichMacalinao) — Scrum Master  
**Document Path:** `docs/sprints/sprint-4-mid-check.md`  
**Reference Issue:** [S4-SM-02] (Issue #232)  

---

## 1. Meeting Overview & Attendance

The Sprint 4 Day 5 Mid-Sprint Check-In was convened to evaluate burnup against the **30 PR target**, assess work-in-progress across all execution waves, verify that Sales header/detail operations and Executive BI Reports are progressing without blockers, and log technical impediments for cross-functional resolution.

### Quorum & Role Attendance

| Role | Name | GitHub Handle | Attendance Status |
| :--- | :--- | :--- | :---: |
| **Scrum Master** | Heindrich Himmler Macalinao | @HeindrichMacalinao | Present (Facilitator) |
| **DevSecOps / DBA** | Chrollofuru | @Chrollofuru | Present |
| **Backend Developer** | Tysennn | @Tysennn | Present |
| **UI/UX Developer** | Alex Gavarra | @AlexGavarra | Present |
| **Test Engineer** | Ythan Orogo | @YthanOrogo | Present |

*Quorum:* 5/5 roles represented (100% attendance).

---

## 2. Sprint 4 Goal & Mid-Sprint Progress Summary

### Sprint 4 Goal
> *"Deliver the complete Sales master-detail transaction engine (with automatic historical price resolution as of sales date), Payment recording and live balance tracking, all 7 Executive BI Reports with PDF/CSV export, Superadmin Audit Log viewer, and full end-to-end regression & production release readiness across all 6 ERP modules."*

### Role-by-Role Progress Review (Day 5)

- **DevSecOps / DBA (@Chrollofuru):**
  - Sales header (`sales`), sales detail (`sales_detail`), and payment (`payment`) schema constraints, foreign keys, and reporting indexes are in place.
  - Analytical views and parameterized queries supporting the 7 Executive BI Reports (Top Sales, Top Customers, Top Products, Salesperson Performance, Unpaid/Partial Balances, Monthly Revenue, and Price History Audit) are progressing on schedule.
  - Seed data scripts for end-to-end demo scenarios are queued for Wave 5/6.
- **Backend Developer (@Tysennn):**
  - **Sales Header & Details:** `POST /api/sales` and `GET /api/sales/:transNo` master-detail endpoints are operational, including server-side historical price lookup against `price_hist` as of `sales_date`.
  - **Payments & Balance:** Payment recording endpoints (`POST /api/sales/:transNo/payments`) and balance calculation (`total_amount - SUM(payments)`) are in active development/review.
  - **BI Reports & Audit Viewer:** Aggregation endpoints for the 7 Executive BI Reports and Superadmin Audit Log viewer are progressing without structural blockers.
- **UI/UX Developer (@AlexGavarra):**
  - Sales Order creation form (customer/employee selection, dynamic line-item table, historical price auto-fill) is wired to backend APIs.
  - Payment modal, live balance badge, and Executive BI Report dashboard layout (with print/PDF export styling) are in active implementation.
- **Test Engineer (@YthanOrogo):**
  - Unit and integration test cases for Sales master-detail creation, historical price resolution, and payment balance updates are underway.
  - Comprehensive E2E workflow test (`S4-TST-04`, Issue #258), full 6-module regression suite (`S4-TST-05`, Issue #259), and final QA sign-off (`S4-TST-06`, Issue #260) are scheduled for Days 8–9.
- **Scrum Master (@HeindrichMacalinao):**
  - Mid-sprint burndown & impediment tracking (`S4-SM-02`, Issue #232) in progress.
  - End-to-End Release Checklist & Live Demo Script (`S4-SM-03`, Issue #233) and Final Peer Evaluations & PR Quota Audit (`S4-SM-04`, Issue #234) queued for Days 8–9.

---

## 3. Burndown & Velocity Tracking (Day 5 Checkpoint)

Sprint 4 targets **30 Pull Requests** across the 5 roles (consistent with Sprints 1–3).

| Role | Assigned Member | Sprint 4 Quota | Completed / Merged | Active / In Review | Remaining | Pace Assessment |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **Scrum Master** | @HeindrichMacalinao | 5 | 1 | 1 (`S4-SM-02`) | 3 (`S4-SM-03`, `04`, `05`) | **On Track** |
| **DevSecOps / DBA** | @Chrollofuru | 6 | 3 | 1 | 2 | **On Track** |
| **Backend Developer** | @Tysennn | 8 | 4 | 2 | 2 | **On Track** |
| **UI/UX Developer** | @AlexGavarra | 5 | 2 | 1 | 2 | **On Track** |
| **Test Engineer** | @YthanOrogo | 6 | 2 | 1 | 3 (`S4-TST-04`, `05`, `06`) | **On Track** |
| **Total** | **All Roles** | **30** | **12** | **6** | **12** | **On Track (60% active/done)** |

---

## 4. Impediment Log & Technical Roadblocks

| ID | Category | Description | Impacted Modules / Tasks | Owner | Mitigation / Resolution Plan | Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :---: |
| **IMP-S4-01** | **Pricing Logic** | Historical price resolution must select the most recent `effDate <= salesDate` for a product; edge cases when a product has no price effective on or before `salesDate` need explicit validation. | Sales Details (`S4-DEV`, `S4-TST`) | @Tysennn, @Chrollofuru | Enforce server-side `ORDER BY effDate DESC LIMIT 1` with `effDate <= salesDate` and return a clear `400 Bad Request` if no valid price exists. | **Mitigating** |
| **IMP-S4-02** | **Data Integrity** | Payment balance synchronization between concurrent payment submissions and `sales` status (`Unpaid`, `Partial`, `Paid`) could drift if not computed atomically. | Payments & Balance (`S4-DEV`, `S4-UIX`) | @Tysennn | Wrap payment insertion and balance recalculation in a single database transaction; reject overpayments exceeding remaining balance. | **Mitigating** |
| **IMP-S4-03** | **UI / Export** | PDF export formatting for the 7 Executive BI Reports (wide tables, page breaks, and currency alignment) renders inconsistently across browser print dialogs. | BI Reports (`S4-UIX`) | @AlexGavarra | Add dedicated `@media print` CSS rules, landscape orientation hints, and clean CSV export fallback for all 7 reports. | **Open** |
| **IMP-S4-04** | **QA / E2E** | Full E2E workflow test (`S4-TST-04`) depends on stable seed data and all 6 modules being merged before Day 8. | E2E & Regression (`S4-TST-04`, `05`) | @YthanOrogo, @HeindrichMacalinao | Freeze schema/API contracts by Day 6; run E2E against deterministic seed state. | **Monitoring** |

---

## 5. Next Steps (Days 6–10)

1. **Day 6:** Complete remaining Sales Payment & BI Report backend endpoints and freeze API contracts.
2. **Day 7:** Finalize BI Report UI, PDF/CSV export polish, and deterministic seed data.
3. **Day 8:** Execute `S4-SM-03` (Release Checklist & Live Demo Script) and `S4-TST-04` (E2E Workflow Test).
4. **Day 9:** Execute `S4-TST-05` (Full 6-Module Regression), `S4-TST-06` (QA Sign-Off), and `S4-SM-04` (Peer Evaluations & PR Audit).
5. **Day 10:** Conduct Sprint 4 Review, Live End-to-End Demo, and Final Retrospective (`S4-SM-05`).
