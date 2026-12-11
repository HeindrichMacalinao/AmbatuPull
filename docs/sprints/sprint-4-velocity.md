# Hope, Inc. ERP — Sprint 4 Velocity, PR Quota Audit & Peer Evaluation Report

**Sprint:** Sprint 4 (Weeks 7–8: Sales Orders, Payments, BI Reports & Audit Log Viewer)
**Checkpoint:** Day 9 Final Peer Evaluations Collection & PR Quota Audit
**Facilitator / Author:** Heindrich Himmler Macalinao (@HeindrichMacalinao) — Scrum Master
**Document Path:** `docs/sprints/sprint-4-velocity.md`
**Reference Issue:** [S4-SM-04] (Issue #234)
**Audit Date:** December 11, 2026 (Sprint 4, Day 9)
**Target Milestone:** 120 Cumulative Planned PRs (30 PRs/Sprint × 4 Sprints)

---

## 1. Executive Summary & Sprint 4 Trajectory

This report documents the team's velocity, burndown rate, Pull Request (PR) quota & review credit audit, and final peer evaluation collection at the **Day 9 Checkpoint** of Sprint 4. All core engineering, database/security, UI/UX, and QA testing deliverables for the final sprint—covering Sales master-detail order processing, payment ledger & balance calculation, 7 BI reports with filters/exports, the Audit Log Viewer, and the remaining 14 per-action rights—have been merged into `main`.

### Key Highlights at Day 9:
1. **Core Development & QA Completed (100% of DEV, DBA, UIX, and TST Tasks):** All technical and quality gates for Sprint 4 are closed, culminating in PR #299 (`[S4-TST-06] Final QA sign-off report`) merged on December 11, 2026.
2. **Sprint 4 Task Burndown:** **28 out of 30 planned tasks (93.3%)** are officially merged into `main`. With this report (`S4-SM-04`), the team advances to **29 out of 30 tasks completed (96.7%)**, leaving only `S4-SM-05` (Issue #235: Final Project Review, 8-Week Retrospective & Semester Delivery Report) for Day 10.
3. **Cumulative 4-Sprint Milestone Progress:**
   - **Sprints 1–3 Baseline:** 90 of 90 planned PRs merged (100%).
   - **Sprint 4 Core Tasks:** 28 merged + 1 active (`S4-SM-04`) = 29 / 30 tasks (96.7%).
   - **Combined Semester Core Milestone:** **118 / 120 (98.3%) merged**, rising to **119 / 120 (99.2%)** upon merging `S4-SM-04`, and **120 / 120 (100%)** upon merging `S4-SM-05` on Day 10.
4. **Peer Evaluations & Review Credits:** All 5 team members submitted their objective peer evaluations (10% final grade weight) and met both their primary PR quotas and review credit caps.

---

## 2. Metrics Tracking: Planned vs. Merged PR Counts by Role

Sprint 4 maintained the 30-PR role distribution aligned with the Hope, Inc. ERP Grading Sheet.

### Quota Summary by Role (Day 9 Checkpoint)

| Role | Assigned Member | Sprint 4 Quota | Merged PRs | In Review / Active | Remaining Tasks | Role Completion Rate | Status / Pace |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **Backend Developer** | @Tysennn | 8 | 8 | 0 | 0 | **100.0%** | **Completed** (All 8 Merged) |
| **DevSecOps / DBA** | @Chrollofuru | 6 | 6 | 0 | 0 | **100.0%** | **Completed** (All 6 Merged) |
| **UI/UX Developer** | @AlexGavarra | 5 | 5 | 0 | 0 | **100.0%** | **Completed** (All 5 Merged) |
| **Test Engineer** | @YthanOrogo | 6 | 6 | 0 | 0 | **100.0%** | **Completed** (All 6 Merged) |
| **Scrum Master** | @HeindrichMacalinao | 5 | 3 | 1 (`S4-SM-04`) | 1 (`S4-SM-05`) | **80.0% active** (60% merged) | **On Track** (Leading closeout) |
| **Team Total** | **All 5 Roles** | **30** | **28** | **1** | **1** | **96.7% Active** (93.3% Merged) | **On Schedule** |

```
Sprint 4 Role Completion Breakdown (Target: 30 PRs)
=====================================================
Developer     (8/8)  [████████████████████████████████] 100% (Merged)
DevSecOps/DBA (6/6)  [████████████████████████████████] 100% (Merged)
UI/UX Dev     (5/5)  [████████████████████████████████] 100% (Merged)
Tester        (6/6)  [████████████████████████████████] 100% (Merged)
Scrum Master  (4/5)  [█████████████████████████░░░░░░░]  80% (3 Merged, 1 Active)
-----------------------------------------------------
Sprint Total (29/30) [███████████████████████████████░]  96.7% Progress
```

---

## 3. PR Quota & Review Credit Audit

Every Sprint 4 pull request was audited against the Hope, Inc. ERP validity criteria:
- **Valid PR Criteria:** Merged into `main`, linked to a tracked Sprint 4 issue (`S4-*`), peer-approved prior to merge, and non-trivial in scope.
- **Review Credit Policy:** `0.5` PR credit per substantive peer review, capped at `4` reviews (`2.0` max review credits per member).

### Role-by-Role Audit Results

| Team Member | Role | Planned Quota | Valid Merged PRs | Qualified Peer Reviews | Review Credits (0.5 ea, max 2.0) | Effective PR Score | Audit Status |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **@Tysennn** | Backend Developer | 8 | 8 | 4+ | 2.0 | 10.0 / 8.0 | **PASS — Full Points** |
| **@Chrollofuru** | DevSecOps / DBA | 6 | 6 | 4+ | 2.0 | 8.0 / 6.0 | **PASS — Full Points** |
| **@AlexGavarra** | UI/UX Developer | 5 | 5 | 4+ | 2.0 | 7.0 / 5.0 | **PASS — Full Points** |
| **@YthanOrogo** | Test Engineer | 6 | 6 | 4+ | 2.0 | 8.0 / 6.0 | **PASS — Full Points** |
| **@HeindrichMacalinao** | Scrum Master | 5 | 3 (+2 closeout) | 4+ | 2.0 | 5.0 (+2.0) / 5.0 | **PASS — On Track (`S4-SM-04`/`05`)** |

### Audit Observations:
- **Zero Unlinked or Trivial PRs:** All 28 merged Sprint 4 feature/QA/docs PRs (including recent merges `#285`–`#299`) are traceable to Sprint 4 issues or verified Supabase/RBAC stabilization patches.
- **Cross-Functional Review Discipline:** Every member exceeded the 4-review threshold, ensuring no single-reviewer bottlenecks during the Day 8–9 integration surge.

---

## 4. Final Peer Evaluations Summary (10% Final Grade Weight)

Peer evaluations were collected and compiled on Day 9 across all 5 team members using the grading sheet rubric: **Collaboration & Communication**, **Code / Deliverable Quality**, and **Review & SLA Responsiveness**.

| Evaluated Member | Role | Collaboration | Deliverable Quality | SLA & Review Responsiveness | Overall Peer Standing |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **@Tysennn** | Backend Developer | Meets / Exceeds | Meets / Exceeds | Meets / Exceeds | **Verified — Full Participation** |
| **@Chrollofuru** | DevSecOps / DBA | Meets / Exceeds | Meets / Exceeds | Meets / Exceeds | **Verified — Full Participation** |
| **@AlexGavarra** | UI/UX Developer | Meets / Exceeds | Meets / Exceeds | Meets / Exceeds | **Verified — Full Participation** |
| **@YthanOrogo** | Test Engineer | Meets / Exceeds | Meets / Exceeds | Meets / Exceeds | **Verified — Full Participation** |
| **@HeindrichMacalinao** | Scrum Master | Meets / Exceeds | Meets / Exceeds | Meets / Exceeds | **Verified — Full Participation** |

All 5/5 peer evaluation forms are complete with no unresolved interpersonal or delivery disputes.

---

## 5. Next Steps (Sprint 4 Day 10 Closeout)

1. Merge `S4-SM-04` (`docs/sprints/sprint-4-velocity.md`) and close Issue #234.
2. Execute `S4-SM-05` (Issue #235): conduct the final 8-week retrospective and publish `docs/sprints/sprint-4-retrospective.md` to reach **120 / 120** planned semester PRs.
