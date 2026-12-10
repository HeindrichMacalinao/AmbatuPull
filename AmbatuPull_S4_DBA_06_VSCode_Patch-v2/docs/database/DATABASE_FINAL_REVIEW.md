# Hope, Inc. ERP — Final Database Production Review & Architecture Documentation

**Task ID:** `[S4-DBA-06]`  
**Sprint / Milestone:** Sprint 4, Day 9 (Final Production Readiness Review)  
**Database Targets:** SQLite 3 (Local / CI Verification) & PostgreSQL 15+ / Supabase (Production)  
**Reference:** Hope, Inc. ERP Roadmap §1, Student Guide §2.1–§3.8 & Production Standards  

---

## 1. Entity-Relationship Diagram (ERD)

```mermaid
erDiagram
    CUSTOMER ||--o{ SALES : "places (ON DELETE RESTRICT)"
    EMPLOYEE ||--o{ SALES : "handles (ON DELETE RESTRICT)"
    EMPLOYEE ||--o{ JOBHISTORY : "holds (ON DELETE RESTRICT)"
    JOB ||--o{ JOBHISTORY : "defines (ON DELETE RESTRICT)"
    DEPARTMENT ||--o{ JOBHISTORY : "assigns (ON DELETE RESTRICT)"
    SALES ||--o{ SALESDETAIL : "contains (ON DELETE RESTRICT)"
    PRODUCT ||--o{ SALESDETAIL : "listed_in (ON DELETE RESTRICT)"
    PRODUCT ||--o{ PRICEHIST : "priced_by (ON DELETE RESTRICT)"
    SALES ||--o{ PAYMENT : "settled_by (ON DELETE RESTRICT)"
    APP_USER ||--o{ AUDIT_LOG : "performs (LEFT JOIN in viewer)"

    CUSTOMER {
        varchar custNo PK
        varchar custName
        varchar address
        varchar payTerms
        varchar status "Active | Inactive"
        varchar stamp
    }

    EMPLOYEE {
        varchar empNo PK
        varchar lastName
        varchar firstName
        char gender
        date birthDate
        date hireDate
        date sepDate "NULL if active"
        varchar status "Active | Inactive"
        varchar stamp
    }

    DEPARTMENT {
        varchar deptCode PK
        varchar deptName
        varchar status "Active | Inactive"
        varchar stamp
    }

    JOB {
        varchar jobCode PK
        varchar jobDesc
        varchar status "Active | Inactive"
        varchar stamp
    }

    JOBHISTORY {
        varchar empNo PK, FK
        date effDate PK
        varchar jobCode FK
        varchar deptCode FK
        numeric salary
        varchar status "Active | Inactive"
        varchar stamp
    }

    PRODUCT {
        varchar prodCode PK
        varchar description
        varchar unit
        varchar status "Active | Inactive"
        varchar stamp
    }

    PRICEHIST {
        varchar prodCode PK, FK
        date effDate PK
        numeric unitPrice
        varchar status "Active | Inactive"
        varchar stamp
    }

    SALES {
        varchar transNo PK
        date salesDate
        varchar custNo FK
        varchar empNo FK
        varchar status "Active | Inactive"
        varchar stamp
    }

    SALESDETAIL {
        varchar transNo PK, FK
        varchar prodCode PK, FK
        integer quantity
        varchar status "Active | Inactive"
        varchar stamp
    }

    PAYMENT {
        varchar ORNo PK
        date payDate
        numeric amount
        varchar transNo FK
        varchar status "Active | Inactive"
        varchar stamp
    }

    APP_USER {
        varchar user_id PK
        varchar username
        varchar full_name
        varchar email
        varchar role "Superadmin | Admin | User"
        varchar status "Active | Inactive"
        varchar stamp
    }

    AUDIT_LOG {
        integer audit_id PK
        timestamp created_at
        varchar user_id FK
        varchar table_name
        varchar record_pk
        varchar action "CREATED | EDITED | DELETED | RESTORED"
        text old_values
        text new_values
        varchar stamp
    }
```

---

## 2. Table & View Data Dictionary

### 2.1 Core Tables

| Table | Primary Key | Foreign Keys | Enforced Constraints & Triggers |
| :--- | :--- | :--- | :--- |
| **`CUSTOMER`** | `custNo` | None | Hard delete, PK mutation, and deactivation (`Active -> Inactive`) blocked if referenced by any `SALES` header (`S4-DBA-05`). |
| **`EMPLOYEE`** | `empNo` | None | Hard delete, PK mutation, and deactivation blocked if referenced by `JOBHISTORY` (`S3-DBA-04`) or `SALES` (`S4-DBA-05`). Active employees require `sepDate IS NULL AND status = 'Active'`. |
| **`DEPARTMENT`** | `deptCode` | None | Department catalog; referenced by `JOBHISTORY` with `ON DELETE RESTRICT`. |
| **`JOB`** | `jobCode` | None | Job classification catalog; referenced by `JOBHISTORY` with `ON DELETE RESTRICT`. |
| **`JOBHISTORY`** | `(empNo, effDate)` | `empNo -> EMPLOYEE`, `jobCode -> JOB`, `deptCode -> DEPARTMENT` | Tracks chronological job and salary progression; latest active `effDate` defines current position. |
| **`PRODUCT`** | `prodCode` | None | Product master catalog; soft-deleted via `status = 'Inactive'`. |
| **`PRICEHIST`** | `(prodCode, effDate)` | `prodCode -> PRODUCT` | Historical price ledger. Current price = latest `Active` price with `effDate <= CURRENT_DATE`. Historical sale lines resolve price as of `SALES.salesDate`. |
| **`SALES`** | `transNo` | `custNo -> CUSTOMER`, `empNo -> EMPLOYEE` | Hard delete blocked if `SALESDETAIL` or `PAYMENT` exists (`ON DELETE RESTRICT` + trigger). Soft-delete (`status = 'Inactive'`) preserves child lines & payments untouched, requires updated `stamp`, and blocks deactivation while `Active` payments exist. Restore requires `Active` customer & employee (`S4-DBA-05`). |
| **`SALESDETAIL`** | `(transNo, prodCode)` | `transNo -> SALES`, `prodCode -> PRODUCT` | Inserting or activating lines onto an `Inactive` sale is blocked (`S4-DBA-05`). |
| **`PAYMENT`** | `ORNo` | `transNo -> SALES` | Official receipts; overpayments and payments on `Inactive` sales are blocked (`S4-DBA-02`). |
| **`app_user`** | `user_id` | None | Application user and RBAC role directory (`Superadmin`, `Admin`, `User`). Credential fields are excluded from all views. |
| **`audit_log`** | `audit_id` | `user_id -> app_user` (logical) | Strictly append-only (`BEFORE UPDATE` and `BEFORE DELETE` blocked). Protected by `FORCE ROW LEVEL SECURITY` in PostgreSQL so only verified `Superadmin` sessions can read (`S4-DBA-04`). |

### 2.2 Reporting & Security Views

| View | Base Tables / Views | Security & Business Logic Guarantees |
| :--- | :--- | :--- |
| **`v_saleline`** | `SALESDETAIL`, `SALES`, `PRICEHIST` | Resolves historical `unitPrice` (`effDate <= salesDate`), computes `lineTotal = quantity * unitPrice`, and flags missing prices (`isMissingPrice`). |
| **`v_sales_summary`** | `SALES`, `v_saleline` | Aggregates `Active` sales headers and `Active` lines; guarantees `SUM(Top Customers) == SUM(Top Products) == SUM(Active Sales)` (`S4-DBA-03`). |
| **`v_sales_balance`** | `v_sales_summary`, `PAYMENT` | Reconciles `transactionTotal` against `Active` payments (`totalPaid`, `balanceDue`, `paymentStatus`). |
| **`v_audit_log_viewer`** | `audit_log` `LEFT JOIN` `app_user` | Formats timestamps in `Asia/Manila` (`PHT`), maps actions to `CREATED`, `EDITED`, `DELETED`, `RESTORED`, or `UNKNOWN`, omits secrets, and sets `WITH (security_invoker = true)` on PostgreSQL 15+ (`S4-DBA-04`). |

---

## 3. Verification Procedures & Commands

### 3.1 SQLite Clean Rebuild, Idempotency & Integrity Verification
Execute against an isolated temporary database (never against a production file):
```bash
bash scripts/db/verify_clean_rebuild.sh
```
This runner executes:
1. Migration sequence & duplicate prefix audit across `db/migrations/` (or `migrations/`).
2. Clean `UP` migration apply (`001` through latest) with `PRAGMA foreign_keys = ON`.
3. Idempotent rerun of `UP` migrations.
4. `DOWN` rollback followed by clean `UP` rebuild.
5. `PRAGMA integrity_check` (`ok`), `PRAGMA foreign_key_check` (`0` rows), and all `db/verify/*.sql` scripts.
6. Online `.backup` and `.restore` into a new empty SQLite file with schema, row count, and financial total comparison.

### 3.2 PostgreSQL / Supabase Health & Corruption Verification
Run against staging or a restored verification database:
```bash
# Check for invalid indexes and unvalidated constraints
psql "$TARGET_DATABASE_URL" -v ON_ERROR_STOP=1 -c "
SELECT n.nspname, c.relname AS invalid_index
FROM pg_index i
JOIN pg_class c ON c.oid = i.indexrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND NOT i.indisvalid;

SELECT conname AS unvalidated_constraint
FROM pg_constraint con
JOIN pg_namespace n ON n.oid = con.connamespace
WHERE n.nspname = 'public' AND NOT con.convalidated;
"

# Optional physical block & B-tree verification (PostgreSQL 14+, requires pg_amcheck extension/superuser)
pg_amcheck --schema=public "$TARGET_DATABASE_URL"
```

---

## 4. Backup & Restore Procedures, Exclusions & Security Risks

### 4.1 Backup & Restore Commands (Environment-Variable Driven)
* **SQLite Backup (Online Backup API):**
  ```bash
  bash scripts/db/backup_restore.sh sqlite-backup db/hope_erp.sqlite backups/sqlite
  ```
* **SQLite Restore (Into a New Empty Target File):**
  ```bash
  bash scripts/db/backup_restore.sh sqlite-restore backups/sqlite/hope_erp_<TIMESTAMP>.sqlite db/hope_erp_restored.sqlite
  ```
* **PostgreSQL / Supabase Backup (`pg_dump --format=custom`):**
  ```bash
  export DATABASE_URL="postgresql://..."
  bash scripts/db/backup_restore.sh pg-backup backups/postgres
  ```
* **PostgreSQL / Supabase Restore (`pg_restore --single-transaction` into an Empty Database):**
  ```bash
  export TARGET_DATABASE_URL="postgresql://..."
  bash scripts/db/backup_restore.sh pg-restore backups/postgres/hope_erp_pg_<TIMESTAMP>.dump
  ```

### 4.2 What Logical Backups Exclude
* **PostgreSQL Cluster-Wide Globals:** `pg_dump --no-owner --no-privileges` captures the `public` schema, tables, views, triggers, RLS policies, indexes, and data, but excludes cluster-wide roles (`CREATE ROLE`), tablespaces, and `pg_hba.conf` rules.
* **Managed Supabase Platform Components:** Logical `pg_dump` backups of `public` do not include Supabase Auth configuration/secrets (`auth` schema JWT secrets, OAuth provider keys), Storage bucket objects, Edge Functions, or Vault secrets—these must be managed via Supabase project configuration backups / Infrastructure-as-Code.
* **SQLite Connection Pragmas:** `PRAGMA foreign_keys = ON` is connection-scoped in SQLite and is not persisted inside the `.sqlite` file header; every application connection pool must issue `PRAGMA foreign_keys = ON` on open.

### 4.3 Security & Operational Risks
1. **Sensitive Data in Backups:** Backup dumps contain employee salaries (`JOBHISTORY.salary`), PII (`EMPLOYEE`), customer records, and audit trails. Never commit `backups/` to Git (`.gitignore` must exclude `backups/` and `*.dump`/`*.sqlite`).
2. **Encryption, Access & Retention:** Enforce `chmod 600` locally, encrypt offsite backups at rest (AES-256 / KMS) and in transit (TLS), restrict bucket/directory access to DevSecOps/DBA roles, and apply a documented retention policy (e.g., 7 daily, 4 weekly, 3 monthly backups with automated expiry).
3. **SQLite Lack of Database-Level RLS:** Unlike PostgreSQL (which enforces `FORCE ROW LEVEL SECURITY` on `audit_log` and `WITH (security_invoker = true)` on `v_audit_log_viewer`), SQLite relies on server-side API authorization checks.
