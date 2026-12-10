#!/usr/bin/env python3
"""S4-DBA-05: isolated SQLite sales lifecycle trigger verification."""
from __future__ import annotations

import shutil
import sqlite3
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TRIGGERS = {
    'trg_customer_protect_referenced',
    'trg_customer_block_delete_referenced',
    'trg_employee_protect_sales_ref',
    'trg_employee_block_delete_sales_ref',
    'trg_sales_block_delete_with_children',
    'trg_sales_status_transition',
    'trg_salesdetail_require_active_sale_ins',
    'trg_salesdetail_require_active_sale_upd',
}


def execute(path: Path, db: sqlite3.Connection) -> None:
    db.executescript(path.read_text(encoding='utf-8'))


def assert_bad(
    db: sqlite3.Connection,
    sql: str,
    args: tuple = (),
    detail: str = 'Cannot',
) -> None:
    db.execute('SAVEPOINT reject_test')
    try:
        try:
            db.execute(sql, args)
        except sqlite3.IntegrityError as exc:
            assert detail in str(exc), f'Wrong rejection for {sql}: {exc}'
        else:
            raise AssertionError(f'Unexpected acceptance of {sql}')
    finally:
        db.execute('ROLLBACK TO SAVEPOINT reject_test')
        db.execute('RELEASE SAVEPOINT reject_test')


def assert_good(db: sqlite3.Connection, sql: str, args: tuple = ()) -> None:
    db.execute('SAVEPOINT allow_test')
    try:
        db.execute(sql, args)
    finally:
        db.execute('ROLLBACK TO SAVEPOINT allow_test')
        db.execute('RELEASE SAVEPOINT allow_test')


def check_integrity(db: sqlite3.Connection) -> None:
    assert db.execute('PRAGMA foreign_keys').fetchone()[0] == 1
    assert db.execute('PRAGMA foreign_key_check').fetchall() == []
    assert db.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'


def setup_fixture(db: sqlite3.Connection) -> None:
    db.executemany(
        'INSERT INTO CUSTOMER(custNo,custName,payTerms,status,stamp) VALUES (?,?,?,?,?)',
        [
            ('S5-C1', 'Referenced customer', 'COD', 'Active', 'TEST'),
            ('S5-C2', 'Unreferenced customer', 'COD', 'Active', 'TEST'),
            ('S5-C3', 'Inactive customer', 'COD', 'Inactive', 'TEST'),
        ],
    )
    db.executemany(
        'INSERT INTO EMPLOYEE(empNo,lastName,firstName,hireDate,status,stamp) VALUES (?,?,?,?,?,?)',
        [
            ('S5-E1', 'Tester', 'Referenced', '2020-01-01', 'Active', 'TEST'),
            ('S5-E2', 'Tester', 'Unreferenced', '2020-01-01', 'Active', 'TEST'),
            ('S5-E3', 'Tester', 'Inactive', '2020-01-01', 'Inactive', 'TEST'),
        ],
    )
    db.execute(
        "INSERT INTO PRODUCT(prodCode,description,status,stamp) VALUES ('S5-P1','Test product','Active','TEST')"
    )
    db.execute(
        "INSERT INTO PRICEHIST(prodCode,effDate,unitPrice,status,stamp) VALUES ('S5-P1','2025-01-01',150,'Active','TEST')"
    )
    db.executemany(
        'INSERT INTO SALES(transNo,salesDate,custNo,empNo,status,stamp) VALUES (?,?,?,?,?,?)',
        [
            ('S5-S1', '2025-01-01', 'S5-C1', 'S5-E1', 'Active', 'TEST'),
            ('S5-S2', '2025-01-02', 'S5-C2', 'S5-E2', 'Active', 'TEST'),
            ('S5-S3', '2025-01-03', 'S5-C3', 'S5-E3', 'Inactive', 'TEST'),
            ('S5-S4', '2025-01-04', 'S5-C1', 'S5-E1', 'Active', 'TEST'),
        ],
    )
    db.executemany(
        'INSERT INTO SALESDETAIL(transNo,prodCode,quantity,status,stamp) VALUES (?,?,?,?,?)',
        [
            ('S5-S1', 'S5-P1', 3, 'Active', 'TEST'),
            ('S5-S3', 'S5-P1', 1, 'Inactive', 'TEST'),
        ],
    )
    db.executemany(
        'INSERT INTO PAYMENT(ORNo,payDate,amount,transNo,status,stamp) VALUES (?,?,?,?,?,?)',
        [
            ('S5-R1', '2025-01-01', 450, 'S5-S1', 'Active', 'TEST'),
            ('S5-R4', '2025-01-04', 25, 'S5-S4', 'Inactive', 'TEST'),
        ],
    )
    db.commit()


def run_behavior_cases(db: sqlite3.Connection) -> None:
    assert_bad(db, "UPDATE CUSTOMER SET custNo='S5-C1X' WHERE custNo='S5-C1'", detail='modify custNo')
    assert_bad(db, "UPDATE CUSTOMER SET status='Inactive' WHERE custNo='S5-C1'", detail='deactivate customer')
    assert_bad(db, "DELETE FROM CUSTOMER WHERE custNo='S5-C1'", detail='delete customer')
    assert_bad(db, "UPDATE EMPLOYEE SET empNo='S5-E1X' WHERE empNo='S5-E1'", detail='modify empNo')
    assert_bad(db, "UPDATE EMPLOYEE SET status='Inactive' WHERE empNo='S5-E1'", detail='deactivate employee')
    assert_bad(db, "DELETE FROM EMPLOYEE WHERE empNo='S5-E1'", detail='delete employee')

    assert_bad(db, "DELETE FROM SALES WHERE transNo='S5-S1'", detail='detail lines exist')
    assert_bad(db, "DELETE FROM SALES WHERE transNo='S5-S4'", detail='payment records exist')
    assert_bad(db, "UPDATE SALES SET transNo='S5-S1X' WHERE transNo='S5-S1'", detail='modify transNo')
    assert_bad(
        db,
        "UPDATE SALES SET status='Inactive',stamp='TEST' WHERE transNo='S5-S1'",
        detail='active payments',
    )
    assert_bad(
        db,
        "UPDATE SALES SET status='Inactive',stamp='TEST' WHERE transNo='S5-S2'",
        detail='Audit stamp',
    )

    assert_bad(
        db,
        "INSERT INTO SALESDETAIL(transNo,prodCode,quantity,status,stamp) VALUES ('S5-S3','S5-P1',1,'Active','TEST')",
        detail='inactive or non-existent sale',
    )
    assert_bad(
        db,
        "UPDATE SALESDETAIL SET status='Active' WHERE transNo='S5-S3'",
        detail='inactive or non-existent sale',
    )

    db.execute("UPDATE PAYMENT SET status='Inactive',stamp='VOID TEST' WHERE ORNo='S5-R1'")
    db.execute("UPDATE SALES SET status='Inactive',stamp='DELETED TEST' WHERE transNo='S5-S1'")
    assert db.execute("SELECT COUNT(*) FROM SALESDETAIL WHERE transNo='S5-S1'").fetchone()[0] == 1
    assert db.execute("SELECT COUNT(*) FROM PAYMENT WHERE transNo='S5-S1'").fetchone()[0] == 1

    # Historical sales continue to block deactivation, per the detailed requirement.
    assert_bad(db, "UPDATE CUSTOMER SET status='Inactive' WHERE custNo='S5-C1'", detail='deactivate customer')
    assert_bad(db, "UPDATE EMPLOYEE SET status='Inactive' WHERE empNo='S5-E1'", detail='deactivate employee')
    db.execute("UPDATE SALES SET status='Active',stamp='RESTORED TEST' WHERE transNo='S5-S1'")
    assert db.execute("SELECT status FROM SALES WHERE transNo='S5-S1'").fetchone()[0] == 'Active'

    assert_bad(
        db,
        "UPDATE SALES SET status='Active',stamp='RESTORED TEST' WHERE transNo='S5-S3'",
        detail='referenced customer is inactive',
    )
    db.execute("UPDATE SALES SET custNo='S5-C1' WHERE transNo='S5-S3'")
    assert_bad(
        db,
        "UPDATE SALES SET status='Active',stamp='RESTORED TEST' WHERE transNo='S5-S3'",
        detail='referenced employee is inactive',
    )

    db.execute("UPDATE SALES SET status='Inactive',stamp='DELETED TEST' WHERE transNo='S5-S2'")
    db.execute("DELETE FROM SALES WHERE transNo='S5-S2'")
    assert_good(db, "UPDATE CUSTOMER SET status='Inactive' WHERE custNo='S5-C2'")
    assert_good(db, "DELETE FROM CUSTOMER WHERE custNo='S5-C2'")
    assert_good(db, "UPDATE EMPLOYEE SET status='Inactive' WHERE empNo='S5-E2'")
    assert_good(db, "DELETE FROM EMPLOYEE WHERE empNo='S5-E2'")
    check_integrity(db)


def verify_variant(schema: str, up: str, down: str) -> None:
    db = sqlite3.connect(':memory:')
    try:
        db.execute('PRAGMA foreign_keys=ON')
        execute(ROOT / schema, db)
        execute(ROOT / up, db)
        found = {
            row[0] for row in db.execute(
                "SELECT name FROM sqlite_master WHERE type='trigger'"
            ) if row[0] in TRIGGERS
        }
        assert found == TRIGGERS, (found, TRIGGERS)

        setup_fixture(db)
        run_behavior_cases(db)

        execute(ROOT / down, db)
        remaining = {
            row[0] for row in db.execute(
                "SELECT name FROM sqlite_master WHERE type='trigger'"
            ) if row[0] in TRIGGERS
        }
        assert not remaining, remaining
        execute(ROOT / up, db)
        restored = {
            row[0] for row in db.execute(
                "SELECT name FROM sqlite_master WHERE type='trigger'"
            ) if row[0] in TRIGGERS
        }
        assert restored == TRIGGERS, (restored, TRIGGERS)
        check_integrity(db)
        print(f'PASS {schema}: trigger behavior and up/down/up')
    finally:
        db.close()


def verify_sql_script() -> None:
    db = sqlite3.connect(':memory:')
    try:
        db.execute('PRAGMA foreign_keys=ON')
        migrations = sorted((ROOT / 'db/migrations').glob('*.sql'))
        for migration in migrations:
            if not migration.name.endswith('.down.sql'):
                execute(migration, db)
        execute(ROOT / 'db/verify/verify_sales_delete_integrity.sql', db)
        assert not db.in_transaction
        assert db.execute("SELECT COUNT(*) FROM CUSTOMER WHERE custNo='C-D01'").fetchone()[0] == 0
        check_integrity(db)
        print('PASS standalone SQL verification script')
    finally:
        db.close()


def verify_node_runner() -> None:
    node = shutil.which('node')
    if not node:
        print('SKIP Node migration runner: node unavailable')
        return

    with tempfile.TemporaryDirectory() as tmp:
        database = Path(tmp) / 'sales-integrity.db'

        def run(*args: str) -> str:
            result = subprocess.run(
                [
                    node,
                    str(ROOT / 'scripts/migrate/index.js'),
                    *args,
                    f'--db={database}',
                    f'--dir={ROOT / "migrations"}',
                ],
                cwd=ROOT,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding='utf-8',
                errors='replace',
                check=False,
            )
            assert result.returncode == 0, result.stdout[-3000:]
            return result.stdout

        run('up')
        db = sqlite3.connect(database)
        try:
            db.execute('PRAGMA foreign_keys=ON')
            assert db.execute(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name LIKE 'trg_%'"
            ).fetchone()[0] >= len(TRIGGERS)
            setup_fixture(db)
            db.execute("UPDATE SALES SET status='Inactive',stamp='DELETED TEST' WHERE transNo='S5-S1'")
            db.execute("UPDATE CUSTOMER SET status='Inactive',stamp='DELETED TEST' WHERE custNo='S5-C1'")
            check_integrity(db)
        finally:
            db.close()

        run('down', '--steps=1')
        db = sqlite3.connect(database)
        try:
            db.execute('PRAGMA foreign_keys=ON')
            assert db.execute(
                "SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?",
                ('trg_sales_status_transition',),
            ).fetchone()
        finally:
            db.close()
        run('up')
        print('PASS Node migration runner up/down/up')


if __name__ == '__main__':
    verify_variant(
        'migrations/001_init_core_schema.sql',
        'migrations/016_sales_delete_integrity.sql',
        'migrations/016_sales_delete_integrity.down.sql',
    )
    verify_variant(
        'db/migrations/001_hope_base_tables.sql',
        'db/migrations/017_sales_delete_integrity.sql',
        'db/migrations/017_sales_delete_integrity.down.sql',
    )
    verify_sql_script()
    verify_node_runner()
    print('ALL S4-DBA-05 SQLITE TESTS PASSED')
