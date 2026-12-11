# Hope, Inc. ERP — End-to-End System Release Checklist & Live Demo Script

**Sprint:** Sprint 4 (Weeks 7–8: Final System Integration & Production Readiness)  
**Document Owner:** Heindrich Himmler Macalinao (@HeindrichMacalinao) — Scrum Master  
**Document Path:** `docs/sprints/sprint-4-release-checklist.md`  
**Reference Issue:** [S4-SM-03] (Issue #233)  

---

## Part 1: Production Release Readiness Checklist

### 1.1 Database Migrations & Schema Integrity
- [ ] All SQL migrations (Sprints 1–4) applied cleanly in sequence with zero errors.
- [ ] Active views (`v_active_customer`, `v_active_product`, etc.) and reporting views/indexes verified.
- [ ] Domain & check constraints verified (`payTerms`, `unit`, non-negative quantities/prices, payment <= balance).
- [ ] Referential integrity verified across `users`, `user_rights`, `customer`, `product`, `price_hist`, `employee`, `department`, `job`, `job_history`, `sales`, `sales_detail`, `payment`, and `audit_log`.
- [ ] Soft-delete (`status = 'Inactive'`) and audit `stamp` columns populated on all relevant entities.

### 1.2 Seed Data & Environment Configuration
- [ ] Deterministic seed data loaded (Superadmin, Admin, Standard User accounts, Customers, Products with multi-date `price_hist`, HR Employees/Departments/Jobs, and sample Sales/Payments).
- [ ] Environment variables (`DATABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, auth secrets) configured in production/staging without committing `.env` secrets.
- [ ] `npm run build` completes with zero TypeScript or Next.js build errors.

### 1.3 Security & Access Control Invariants
- [ ] **Three-Role Hierarchy Enforced:** Superadmin, Admin, and User permissions enforced on both UI and server API routes.
- [ ] **Last-Superadmin Safeguard:** System blocks deactivating, demoting, or removing the final active Superadmin account.
- [ ] **Granular Per-Action Rights:** All Customer, Product, HR, Sales, and Report per-action rights enforced server-side.
- [ ] **RA 10173 (Data Privacy Act) Compliance:** Employee salary and sensitive HR compensation fields masked/restricted to authorized roles only.
- [ ] **Audit Logging:** All critical mutations (approvals, rights changes, soft-deletes, restores, sales, payments) recorded in `audit_log`.

### 1.4 Automated Test Coverage & QA Sign-Off
- [ ] Unit & integration tests passing for Auth, Customers, Products/Price History, HR, Sales, and Payments.
- [ ] End-to-End workflow test (`S4-TST-04`) passing cleanly without manual DB intervention.
- [ ] Full 6-module regression suite (`S4-TST-05`) passing with zero regressions.
- [ ] Zero open Critical or High severity defects; QA Sign-Off (`S4-TST-06`) completed.

---

## Part 2: Comprehensive Live Demo Script (End-to-End Walkthrough)

**Target Duration:** 12–15 minutes  
**Roles Demonstrated:** Standard User, Admin, Superadmin  
**Modules Covered:** Auth & User Management, Customers & Products, HR, Sales & Payments, Executive BI Reports, Audit Log Viewer

### Step 1: User Registration (Standard User)
1. Open the application login/register page in a clean browser session.
2. Register a new user account (e.g., `demo.clerk@hopeinc.test`).
3. **Verify:** Account is created in `Pending` status; attempting to log in before approval is blocked with a clear pending-approval message.

### Step 2: Admin Approval & Rights Assignment (Admin / Superadmin)
1. Log in as **Admin** (or **Superadmin**).
2. Navigate to **User Management → Pending Approvals** and approve `demo.clerk@hopeinc.test`.
3. Open **Rights Assignment** for `demo.clerk@hopeinc.test` and grant granular permissions (e.g., Customer View/Create, Product View, Sales Create/View, Payment Create).
4. **Verify:** Audit log records the approval and rights assignment; last-superadmin safeguard remains active.

### Step 3: Customer & Product CRUD + Price History (Authorized User / Admin)
1. Log in as `demo.clerk@hopeinc.test` (verifying only permitted modules/actions appear).
2. Navigate to **Customers**: create a new customer, edit a field, and demonstrate live search.
3. Navigate to **Products**: inspect a product's **Price History** modal showing chronological effective dates (`effDate`).
4. *(As Admin)* Demonstrate **Soft Delete** (`Inactive`) and **Restore** on a test record, verifying `stamp` metadata updates.

### Step 4: Sales Order Creation & Historical Price Auto-Fill
1. Navigate to **Sales → New Sale**.
2. Select a **Customer** and an **Employee** (salesperson from HR module) and set the **Sales Date**.
3. Add line items by selecting **Products**.
4. **Verify:** Unit price automatically populates from `price_hist` using the most recent `effDate <= salesDate`.
5. Submit the sale and confirm the generated **Transaction Number (`transNo`)** and initial **Unpaid** status.

### Step 5: Payment Recording & Live Balance View
1. Open the newly created Sale's **Detail / Payment** view.
2. Record a **partial payment** (e.g., 50% of `total_amount`).
3. **Verify:** Remaining balance updates immediately (`total_amount - paid_amount`), and sale status transitions to **Partial**.
4. Record the **remaining balance** payment and verify status transitions to **Paid** with zero remaining balance.

### Step 6: 7 Executive BI Reports
1. Navigate to **Reports → Executive BI Dashboard** (as Admin/Superadmin).
2. Walk through all **7 Executive BI Reports**:
   1. Top Sales Transactions
   2. Top Customers by Revenue
   3. Top Selling Products
   4. Salesperson Performance
   5. Unpaid & Partial Balances Aging
   6. Monthly Revenue Summary
   7. Product Price History Audit
3. **Verify:** The newly created sale and payments appear accurately in Top Sales, Top Customers, and Revenue reports; demonstrate **PDF/Print** and **CSV** export.

### Step 7: Superadmin Audit Log Viewer
1. Log in as **Superadmin** and open **System → Audit Log Viewer**.
2. Filter by recent actions or user (`demo.clerk@hopeinc.test`).
3. **Verify:** Complete, tamper-evident trail of registration, approval, rights assignment, customer/product changes, sale creation, and payment recording is visible.
