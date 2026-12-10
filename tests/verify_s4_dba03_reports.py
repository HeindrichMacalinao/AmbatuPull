#!/usr/bin/env python3
"""Disposable SQLite integration verification for S4-DBA-03 reports."""
from __future__ import annotations
import sqlite3
import tempfile
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def run_sql(conn: sqlite3.Connection, relative: str) -> None:
    conn.executescript((ROOT / relative).read_text(encoding="utf-8"))


def rows(conn: sqlite3.Connection, relative: str, params: dict | None = None):
    sql = (ROOT / relative).read_text(encoding="utf-8")
    return conn.execute(sql, params or {}).fetchall()


def expect(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)
    print("PASS", message)


def fixture(conn: sqlite3.Connection) -> None:
    conn.execute("PRAGMA foreign_keys = ON")
    # The main runner schema ships baseline JOB/DEPARTMENT rows; the historical
    # SQLite schema does not, so add the same isolated references idempotently.
    conn.execute("INSERT OR IGNORE INTO JOB(jobCode,jobDesc,status,stamp) VALUES('DEV_LEAD','Lead Software Engineer','Active','TEST S4-DBA-03')")
    conn.execute("INSERT OR IGNORE INTO JOB(jobCode,jobDesc,status,stamp) VALUES('MGR_SALES','Sales Manager','Active','TEST S4-DBA-03')")
    conn.execute("INSERT OR IGNORE INTO DEPARTMENT(deptCode,deptName,status,stamp) VALUES('IT','Information Technology','Active','TEST S4-DBA-03')")
    conn.execute("INSERT OR IGNORE INTO DEPARTMENT(deptCode,deptName,status,stamp) VALUES('SALES','Sales & Marketing','Active','TEST S4-DBA-03')")
    conn.executemany(
        "INSERT INTO CUSTOMER(custNo,custName,status,stamp) VALUES(?,?,?,?)",
        [
            ("C-RP01", "Report Active Customer", "Active", "TEST S4-DBA-03"),
            ("C-RP02", "Report Inactive Customer", "Inactive", "TEST S4-DBA-03"),
        ],
    )
    conn.executemany(
        "INSERT INTO EMPLOYEE(empNo,lastName,firstName,hireDate,sepDate,status,stamp) VALUES(?,?,?,?,?,?,?)",
        [
            ("E-RP01", "Report", "Alice", "2020-01-01", None, "Active", "TEST S4-DBA-03"),
            ("E-RP02", "Report", "Bob", "2020-01-01", None, "Inactive", "TEST S4-DBA-03"),
            ("E-RP03", "Report", "Carol", "2020-01-01", "2025-01-01", "Active", "TEST S4-DBA-03"),
            ("E-RP04", "Report", "Drew", "2021-01-01", None, "Active", "TEST S4-DBA-03"),
        ],
    )
    conn.executemany(
        "INSERT INTO PRODUCT(prodCode,description,unit,status,stamp) VALUES(?,?,?,?,?)",
        [
            ("P-RP01", "Report Active Product", "pcs", "Active", "TEST S4-DBA-03"),
            ("P-RP02", "Report Inactive Product", "pcs", "Inactive", "TEST S4-DBA-03"),
        ],
    )
    conn.executemany(
        "INSERT INTO PRICEHIST(prodCode,effDate,unitPrice,status,stamp) VALUES(?,?,?,?,?)",
        [
            ("P-RP01", "2026-01-01", 10.00, "Active", "TEST S4-DBA-03"),
            ("P-RP01", "2026-02-01", 12.00, "Active", "TEST S4-DBA-03"),
            ("P-RP01", "2026-02-15", 13.00, "Inactive", "TEST S4-DBA-03"),
            ("P-RP01", "2026-03-01", 20.00, "Active", "TEST S4-DBA-03"),
            ("P-RP01", "2026-04-01", 99.00, "Active", "TEST S4-DBA-03"),
            ("P-RP02", "2026-01-01", 50.00, "Inactive", "TEST S4-DBA-03"),
        ],
    )
    conn.executemany(
        "INSERT INTO SALES(transNo,salesDate,custNo,empNo,status,stamp) VALUES(?,?,?,?,?,?)",
        [
            ("RPT-001", "2026-01-31", "C-RP01", "E-RP01", "Active", "TEST S4-DBA-03"),
            ("RPT-002", "2026-02-01", "C-RP01", "E-RP01", "Active", "TEST S4-DBA-03"),
            ("RPT-003", "2026-02-28", "C-RP02", "E-RP01", "Active", "TEST S4-DBA-03"),
            ("RPT-004", "2026-03-01", "C-RP02", "E-RP01", "Active", "TEST S4-DBA-03"),
            ("RPT-005", "2026-02-20", "C-RP01", "E-RP01", "Active", "TEST S4-DBA-03"),
            ("RPT-006", "2026-02-21", "C-RP01", "E-RP01", "Active", "TEST S4-DBA-03"),
            ("RPT-007", "2026-02-22", "C-RP01", "E-RP01", "Inactive", "TEST S4-DBA-03"),
            ("RPT-009", "2026-03-01 23:59:59", "C-RP01", "E-RP01", "Active", "TEST S4-DBA-03"),
        ],
    )
    conn.executemany(
        "INSERT INTO SALESDETAIL(transNo,prodCode,quantity,status,stamp) VALUES(?,?,?,?,?)",
        [
            ("RPT-001", "P-RP01", 2, "Active", "TEST S4-DBA-03"),
            ("RPT-002", "P-RP01", 3, "Active", "TEST S4-DBA-03"),
            ("RPT-003", "P-RP01", 1, "Active", "TEST S4-DBA-03"),
            ("RPT-003", "P-RP02", 2, "Active", "TEST S4-DBA-03"),
            ("RPT-004", "P-RP01", 1, "Active", "TEST S4-DBA-03"),
            ("RPT-005", "P-RP01", 2, "Active", "TEST S4-DBA-03"),
            ("RPT-005", "P-RP02", 9, "Inactive", "TEST S4-DBA-03"),
            ("RPT-006", "P-RP01", 4, "Inactive", "TEST S4-DBA-03"),
            ("RPT-007", "P-RP01", 10, "Active", "TEST S4-DBA-03"),
        ],
    )
    conn.executemany(
        "INSERT INTO JOBHISTORY(empNo,jobCode,effDate,salary,deptCode,status,stamp) VALUES(?,?,?,?,?,?,?)",
        [
            ("E-RP01", "DEV_LEAD", "2020-01-01", 50000, "IT", "Active", "TEST S4-DBA-03"),
            ("E-RP01", "MGR_SALES", "2024-01-01", 65000, "SALES", "Active", "TEST S4-DBA-03"),
        ],
    )



def verify_historical_migration_cycle() -> None:
    conn = sqlite3.connect(":memory:")
    try:
        for migration in (
            "db/migrations/001_hope_base_tables.sql",
            "db/migrations/009_active_hr_views_indexes.sql",
            "db/migrations/013_sales_pricing_views.sql",
            "db/migrations/014_payment_ledger_balance.sql",
            "db/migrations/015_executive_bi_report_indexes.sql",
        ):
            run_sql(conn, migration)
        expected = {
            "idx_s4_sales_active_date_customer",
            "idx_s4_salesdetail_active_trans_product",
            "idx_s4_pricehist_product_status_effdate",
            "idx_s4_employee_active_directory",
        }
        found = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='index'")}
        expect(expected <= found, "historical SQLite schema installs S4-DBA-03 indexes")
        run_sql(conn, "db/migrations/015_executive_bi_report_indexes.down.sql")
        found = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='index'")}
        expect(not (expected & found), "historical SQLite down migration removes only S4-DBA-03 indexes")
        run_sql(conn, "db/migrations/015_executive_bi_report_indexes.sql")
        print("PASS historical SQLite migration up/down/up")
    finally:
        conn.close()


def verify_report_date_window_plans() -> None:
    conn = sqlite3.connect(":memory:")
    try:
        conn.execute("PRAGMA foreign_keys = ON")
        for migration in (
            "migrations/001_init_core_schema.sql",
            "migrations/008_active_hr_views_indexes.sql",
            "migrations/012_sales_pricing_views.sql",
            "migrations/013_payment_ledger_balance.sql",
            "migrations/014_executive_bi_report_indexes.sql",
        ):
            run_sql(conn, migration)
        conn.execute("INSERT INTO CUSTOMER(custNo,custName,status,stamp) VALUES('C-PLAN','Plan Customer','Active','TEST')")
        conn.execute("INSERT INTO EMPLOYEE(empNo,lastName,firstName,hireDate,status,stamp) VALUES('E-PLAN','Plan','Employee','2020-01-01','Active','TEST')")
        first_date = date(2000, 1, 1)
        conn.executemany(
            "INSERT INTO SALES(transNo,salesDate,custNo,empNo,status,stamp) VALUES(?,?,?,?,?,?)",
            (
                (f"PL{i:08d}", (first_date + timedelta(days=i % 9000)).isoformat(),
                 "C-PLAN", "E-PLAN", "Active" if i % 2 else "Inactive", "TEST")
                for i in range(50_000)
            ),
        )
        conn.execute("ANALYZE")
        params = {"start_date": "2024-01-01", "end_date": "2024-01-31", "top_n": 10}
        for report in (
            "db/reports/sqlite/01_top_customers.sql",
            "db/reports/sqlite/03_top_products.sql",
            "db/reports/sqlite/07_top_sales.sql",
        ):
            sql = (ROOT / report).read_text(encoding="utf-8")
            plan = " | ".join(
                row[3] for row in conn.execute("EXPLAIN QUERY PLAN " + sql, params)
            )
            expect("idx_s4_sales_active_date_customer" in plan and "salesDate>?" in plan and "salesDate<?" in plan,
                   f"{Path(report).name} uses the active sales date-range index on representative data")
            expect("MATERIALIZE v_saleline" not in plan,
                   f"{Path(report).name} avoids materializing all v_saleline rows")
    finally:
        conn.close()


def verify_historical_report_suite() -> None:
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    try:
        for migration in (
            "db/migrations/001_hope_base_tables.sql",
            "db/migrations/009_active_hr_views_indexes.sql",
            "db/migrations/013_sales_pricing_views.sql",
            "db/migrations/014_payment_ledger_balance.sql",
            "db/migrations/015_executive_bi_report_indexes.sql",
        ):
            run_sql(conn, migration)
        fixture(conn)
        # The historical SQLite schema permits a nullable SALES.custNo. Verify that
        # the report labels that transaction as Unassigned without losing it.
        conn.execute("INSERT INTO SALES(transNo,salesDate,custNo,empNo,status,stamp) VALUES('RPT-008','2026-02-10',NULL,'E-RP01','Active','TEST S4-DBA-03')")
        params = {"start_date": "2026-01-31", "end_date": "2026-03-01", "top_n": 100}
        customers = rows(conn, "db/reports/sqlite/01_top_customers.sql", params)
        products = rows(conn, "db/reports/sqlite/03_top_products.sql", params)
        sales = rows(conn, "db/reports/sqlite/07_top_sales.sql", params)
        current_products = rows(conn, "db/reports/sqlite/02_product_master_list.sql", {"as_of_date":"2026-02-28"})
        active_employees = rows(conn, "db/reports/sqlite/04_active_employees.sql")
        all_employees = rows(conn, "db/reports/sqlite/05_all_employees.sql")
        total_c = round(sum(float(r["salesAmount"]) for r in customers), 2)
        total_p = round(sum(float(r["salesAmount"]) for r in products), 2)
        total_s = round(conn.execute("SELECT SUM(transactionTotal) FROM v_sales_summary WHERE transNo LIKE 'RPT-%'").fetchone()[0], 2)
        expect(total_c == total_p == total_s == 112.00, "historical SQLite reports reconcile all-row totals")
        expect(len(sales) == 8 and any(r["transNo"] == "RPT-009" for r in sales),
               "historical SQLite Top Sales includes unassigned sale and end-date timestamp boundary")
        expect(any(r["custNo"] is None and r["customerName"] == "Unassigned" and r["isUnassignedCustomer"] == 1
                   for r in customers), "nullable customer sale is flagged and grouped as Unassigned")
        expect(any(r["transNo"] == "RPT-008" and r["isUnassignedCustomer"] == 1 for r in sales),
               "Top Sales flags transaction without a customer")
        expect(any(r["prodCode"] == "P-RP02" and r["missingPriceLineCount"] == 1 for r in products),
               "historical SQLite Top Products flags missing price")
        expect(any(r["prodCode"] == "P-RP01" and float(r["currentUnitPrice"]) == 12.0 for r in current_products),
               "historical SQLite Product Master List query executes")
        expect(rows(conn, "db/reports/sqlite/02_product_master_list.sql", {"as_of_date": None}) == [],
               "historical SQLite Product Master List returns no rows for NULL as-of date")
        expect({r["empNo"] for r in active_employees} == {"E-RP01", "E-RP04"}
               and len(all_employees) >= 4, "historical SQLite Active/All Employee reports execute")
        expect(any(r["empNo"] == "E-RP04" and r["hasJobHistory"] == 0
                   for r in rows(conn, "db/reports/sqlite/06_employee_job_history.sql", {"emp_no":"E-RP04"})),
               "historical SQLite Employee Job History preserves no-history employee")
        print("PASS historical SQLite report suite (all seven SQL files are compatible)")
    finally:
        conn.close()

def main() -> None:
    with tempfile.TemporaryDirectory(prefix="s4-dba03-") as temp_dir:
        db_path = Path(temp_dir) / "reports.sqlite"
        conn = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row
        try:
            # Initialize a disposable DB with the repository's base schema and prerequisite views.
            run_sql(conn, "migrations/001_init_core_schema.sql")
            run_sql(conn, "migrations/008_active_hr_views_indexes.sql")
            run_sql(conn, "migrations/012_sales_pricing_views.sql")
            run_sql(conn, "migrations/013_payment_ledger_balance.sql")
            run_sql(conn, "migrations/014_executive_bi_report_indexes.sql")

            # The SQL-only verification script must leave no fixture data behind.
            verify_sql = (ROOT / "db/verify/verify_reports_consistency.sql").read_text(encoding="utf-8")
            verify_sql = "\n".join(line for line in verify_sql.splitlines() if not line.startswith("."))
            conn.executescript(verify_sql)
            expect(conn.execute("SELECT COUNT(*) FROM SALES WHERE transNo LIKE 'RPT-%'").fetchone()[0] == 0,
                   "SQL verification script rolls back all fixture data")

            index_names = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='index'")}
            expected_indexes = {
                "idx_s4_sales_active_date_customer",
                "idx_s4_salesdetail_active_trans_product",
                "idx_s4_pricehist_product_status_effdate",
                "idx_s4_employee_active_directory",
            }
            expect(expected_indexes <= index_names, "all S4-DBA-03 indexes installed")

            # Verify rollback and re-apply on the same disposable database.
            run_sql(conn, "migrations/014_executive_bi_report_indexes.down.sql")
            after_down = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='index'")}
            expect(not (expected_indexes & after_down), "S4-DBA-03 down migration removes only its indexes")
            run_sql(conn, "migrations/014_executive_bi_report_indexes.sql")

            fixture(conn)
            params = {"start_date": "2026-01-31", "end_date": "2026-03-01", "top_n": 100}
            customers = rows(conn, "db/reports/sqlite/01_top_customers.sql", params)
            products = rows(conn, "db/reports/sqlite/03_top_products.sql", params)
            sales = rows(conn, "db/reports/sqlite/07_top_sales.sql", params)

            customer_total = round(sum(float(r["salesAmount"]) for r in customers), 2)
            product_total = round(sum(float(r["salesAmount"]) for r in products), 2)
            active_sales_total = round(conn.execute("SELECT SUM(transactionTotal) FROM v_sales_summary WHERE salesDate >= ? AND salesDate < date(?, '+1 day')", (params["start_date"], params["end_date"])).fetchone()[0], 2)
            expect(customer_total == product_total == active_sales_total == 112.00,
                   "Top Customers = Top Products = active sales total across all rows (112.00)")

            c2 = next(r for r in customers if r["custNo"] == "C-RP02")
            expect(c2["customerStatus"] == "Inactive" and float(c2["salesAmount"]) == 32.00,
                   "historical sales for inactive customer remain included")
            p2 = next(r for r in products if r["prodCode"] == "P-RP02")
            expect(p2["productStatus"] == "Inactive" and p2["missingPriceLineCount"] == 1 and float(p2["salesAmount"]) == 0.00,
                   "historical sales for inactive product remain visible and missing price is flagged")

            line_prices = {
                r["transNo"]: (float(r["unitPrice"]) if r["unitPrice"] is not None else None)
                for r in conn.execute("SELECT transNo,unitPrice FROM v_saleline WHERE transNo IN ('RPT-001','RPT-002','RPT-003','RPT-004') AND prodCode='P-RP01'")
            }
            expect(line_prices == {"RPT-001": 10.0, "RPT-002": 12.0, "RPT-003": 12.0, "RPT-004": 20.0},
                   "historical price selection works before/on/after price changes and ignores inactive/future prices")

            summary = {r["transNo"]: r for r in conn.execute("SELECT * FROM v_sales_summary WHERE transNo LIKE 'RPT-%'")}
            expect(summary["RPT-003"]["missingPriceCount"] == 1 and summary["RPT-003"]["hasMissingPrice"] == 1 and float(summary["RPT-003"]["transactionTotal"]) == 12.0,
                   "missing-price sale exposes partial amount and missing-price flag")
            expect(summary["RPT-005"]["totalLines"] == 1 and float(summary["RPT-005"]["transactionTotal"]) == 24.0,
                   "inactive sales line is excluded from totals")
            expect(summary["RPT-006"]["totalLines"] == 0 and float(summary["RPT-006"]["transactionTotal"]) == 0.0,
                   "sale with no active lines remains present with zero total")
            expect("RPT-007" not in summary, "inactive sale is excluded")

            current_products = rows(conn, "db/reports/sqlite/02_product_master_list.sql", {"as_of_date": "2026-02-28"})
            current_by_code = {r["prodCode"]: r for r in current_products}
            expect("P-RP01" in current_by_code and "P-RP02" not in current_by_code
                   and float(current_by_code["P-RP01"]["currentUnitPrice"]) == 12.0
                   and current_by_code["P-RP01"]["currentPriceEffDate"] == "2026-02-01",
                   "Product Master List uses latest active price on/before as-of date and active products only")
            expect(rows(conn, "db/reports/sqlite/02_product_master_list.sql", {"as_of_date": None}) == [],
                   "Product Master List returns no rows for a NULL as-of date")

            active_employees = rows(conn, "db/reports/sqlite/04_active_employees.sql")
            all_employees = rows(conn, "db/reports/sqlite/05_all_employees.sql")
            expect({r["empNo"] for r in active_employees} == {"E-RP01", "E-RP04"},
                   "Active Employees excludes soft-deleted and separated employees")
            expect({r["empNo"] for r in all_employees} >= {"E-RP01", "E-RP02", "E-RP03", "E-RP04"},
                   "All Employees includes inactive and separated employees")
            history = rows(conn, "db/reports/sqlite/06_employee_job_history.sql", {"emp_no": "E-RP01"})
            no_history = rows(conn, "db/reports/sqlite/06_employee_job_history.sql", {"emp_no": "E-RP04"})
            expect(len(history) == 2 and [r["salary"] for r in history] == [50000, 65000],
                   "Employee Job History returns chronological job/salary progression")
            expect(len(no_history) == 1 and no_history[0]["hasJobHistory"] == 0 and no_history[0]["effDate"] is None,
                   "employee with no job history is preserved by LEFT JOIN")

            expect(len(sales) == 7 and sales[0]["transNo"] == "RPT-002" and any(r["transNo"] == "RPT-009" for r in sales),
                   "Top Sales returns active sales and includes the end-date timestamp boundary")
            top3 = rows(conn, "db/reports/sqlite/07_top_sales.sql", {**params, "top_n": 3})
            expect(len(top3) == 3 and [r["transNo"] for r in top3] == ["RPT-002", "RPT-005", "RPT-001"],
                   "Top N returns exactly N rows and resolves cutoff ties by transaction number")
            one_day = rows(conn, "db/reports/sqlite/07_top_sales.sql", {"start_date": "2026-02-01", "end_date": "2026-02-01", "top_n": 100})
            expect([r["transNo"] for r in one_day] == ["RPT-002"], "inclusive single-day date boundary is included")
            reversed_range = rows(conn, "db/reports/sqlite/07_top_sales.sql", {"start_date": "2026-03-02", "end_date": "2026-03-01", "top_n": 10})
            expect(reversed_range == [], "reversed date range returns no rows (application validator rejects it)")
            for report in (
                "db/reports/sqlite/01_top_customers.sql",
                "db/reports/sqlite/03_top_products.sql",
                "db/reports/sqlite/07_top_sales.sql",
            ):
                for bad_n in (0, -1, 101, 1.5, "1.5", "1e2", " 1", "01"):
                    bad = rows(conn, report, {**params, "top_n": bad_n})
                    expect(bad == [], f"{Path(report).name} rejects invalid Top N {bad_n!r}")

            stored_total_cols = [r[1] for r in conn.execute("PRAGMA table_info('SALES')") if "total" in r[1].lower()]
            expect(not stored_total_cols, "SALES has no stored total column")
            duplicate_prices = conn.execute("SELECT COUNT(*) FROM (SELECT prodCode,effDate FROM PRICEHIST GROUP BY prodCode,effDate HAVING COUNT(*)>1)").fetchone()[0]
            expect(duplicate_prices == 0, "no duplicate PRICEHIST (prodCode, effDate) rows")
            fk_violations = conn.execute("PRAGMA foreign_key_check").fetchall()
            expect(not fk_violations, "foreign-key check passes")
            integrity = conn.execute("PRAGMA integrity_check").fetchone()[0]
            expect(integrity == "ok", "SQLite integrity_check passes")
            print("ALL S4-DBA-03 SQLITE REPORT TESTS PASSED")
        finally:
            conn.close()
    verify_historical_migration_cycle()
    verify_report_date_window_plans()
    verify_historical_report_suite()


if __name__ == "__main__":
    main()
