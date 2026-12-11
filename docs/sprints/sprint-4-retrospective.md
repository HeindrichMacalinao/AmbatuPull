# Hope, Inc. ERP — Final Project Review, 8-Week Retrospective & Semester Delivery Report

**Sprint:** Sprint 4 (Day 10 — Final Semester Sign-Off)
**Facilitator / Author:** Heindrich Himmler Macalinao (@HeindrichMacalinao) — Scrum Master
**Document Path:** `docs/sprints/sprint-4-retrospective.md`
**Reference Issue:** [S4-SM-05] (Issue #235)
**Date:** December 11, 2026
**Target Milestone:** 120 / 120 Planned Semester PRs (Sprints 1–4)

---

## 1. Executive Summary & Semester Sign-Off

This report marks the official closure of the **Hope, Inc. ERP** 8-week development lifecycle across **Sprints 1 through 4**. All six core ERP modules, database integrity & security controls, interactive React interfaces, automated test suites, and Scrum governance artifacts have been delivered and verified.

With the completion of `S4-SM-04` (Issue #234) and this final closeout report (`S4-SM-05`, Issue #235), the team achieves **120 / 120 planned semester pull requests (100.0%)** alongside additional stabilization, refactoring, and Supabase integration patches.

---

## 2. Semester Delivery Compilation (All 6 ERP Modules)

| ERP Module | Sprint(s) | Key Deliverables | Status |
| :--- | :---: | :--- | :---: |
| **1. Authentication & User Management** | Sprint 1 | Supabase Auth, RBAC roles, user CRUD, soft-delete/restore, session & route guards | **Delivered & Verified** |
| **2. Customer Management** | Sprint 2 | Customer CRUD APIs, soft-delete with admin restore, per-action rights, live UI | **Delivered & Verified** |
| **3. Product & Price History Management** | Sprint 2 | Product CRUD, parent-child chronological Price History, packaging unit constraints | **Delivered & Verified** |
| **4. Sales Order Processing** | Sprints 3–4 | Master-detail sales orders, historical pricing snapshots, order lifecycle & receipts | **Delivered & Verified** |
| **5. Payment Ledger & Balances** | Sprint 4 | Payment recording, balance calculation, ledger integrity, automated test coverage | **Delivered & Verified** |
| **6. BI Reports & Audit Log Viewer** | Sprint 4 | 7 BI reports with filters & exports, Audit Log Viewer, remaining 14 per-action rights | **Delivered & Verified** |

---

## 3. Aggregate Velocity & Quality Metrics (Sprints 1–4)

| Sprint | Planned PRs | Completed PRs | Completion Rate | QA Sign-Off |
| :--- | :---: | :---: | :---: | :--- |
| **Sprint 1** (Weeks 1–2) | 30 | 30 | **100.0%** | Passed (`S1-TST-06`) |
| **Sprint 2** (Weeks 3–4) | 30 | 30 | **100.0%** | Passed (`S2-TST-06`) |
| **Sprint 3** (Weeks 5–6) | 30 | 30 | **100.0%** | Passed (`S3-TST-06`) |
| **Sprint 4** (Weeks 7–8) | 30 | 30 | **100.0%** | Passed (`S4-TST-06`, PR #299) |
| **Semester Total** | **120** | **120** | **100.0%** | **All Modules Signed Off** |

### Role-Level Semester Accountability
- **Backend Developer (@Tysennn):** 32/32 planned PRs delivered (8 per sprint).
- **DevSecOps / DBA (@Chrollofuru):** 24/24 planned PRs delivered (6 per sprint).
- **UI/UX Developer (@AlexGavarra):** 20/20 planned PRs delivered (5 per sprint).
- **Test Engineer (@YthanOrogo):** 24/24 planned PRs delivered (6 per sprint).
- **Scrum Master (@HeindrichMacalinao):** 20/20 planned PRs delivered (5 per sprint).

---

## 4. 8-Week Team Retrospective

### What Went Well
1. **Wave-Synchronized Execution:** Structuring each sprint into clear dependency waves (Schema/Security → Backend APIs → UI/UX → QA & Sign-off) prevented merge conflicts and kept `main` deployable.
2. **Strict PR & Review Discipline:** Enforcing issue-linked PRs, peer approvals, and review credits eliminated single-reviewer bottlenecks and maintained high code quality.
3. **End-to-End QA Coverage:** Every sprint closed with a dedicated regression suite and formal QA sign-off (`S1-TST-06` through `S4-TST-06`).

### Challenges & How We Adapted
1. **Workstation & Environment Disruptions:** Early hardware/environment setbacks (e.g., Sprint 2 QA workstation failure) were absorbed through cross-functional pairing and cloud-backed Supabase environments.
2. **Supabase & RBAC Alignment:** Late-sprint schema and RBAC edge cases in Sprint 4 were resolved cleanly via targeted stabilization PRs (`#290`–`#294`) before final QA sign-off.

### Key Architectural & Process Learnings
- **Database-First Integrity:** Enforcing constraints, triggers, and RLS/RBAC policies at the PostgreSQL/Supabase layer alongside API route guards provided defense-in-depth.
- **Automated Regression Suites:** Maintaining cumulative regression tests across sprints caught cross-module regressions early during the Sales & Payments integration.

---

## 5. Final Project Closure

With all 120 planned PRs accounted for, all 6 ERP modules verified, and final peer evaluations & PR quota audits completed in `S4-SM-04`, the **Hope, Inc. ERP** project is officially **complete and ready for final semester submission**.
