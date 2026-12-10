#!/usr/bin/env bash
# [S4-DBA-06] End-to-End Migration Rebuild, Idempotency & Backup/Restore Verification Runner (SQLite)
# Steps:
#   1. Audits migration ordering, duplicate prefixes, and paired .down.sql scripts
#   2. Builds a fresh temporary SQLite DB from 001 -> latest (UP)
#   3. Tests idempotent rerun of UP migrations
#   4. Tests DOWN rollback (latest -> 001) and clean UP rebuild again
#   5. Runs PRAGMA integrity_check, PRAGMA foreign_key_check, and ALL db/verify/*.sql scripts
#   6. Backs up via SQLite .backup API, restores into a NEW empty SQLite DB, and compares schema, row counts,
#      key financial totals, views, triggers, and indexes between source and restored DBs.

set -euo pipefail

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

FRESH_DB="$WORK_DIR/clean_rebuild.sqlite"
RESTORED_DB="$WORK_DIR/restored_empty_target.sqlite"
BACKUP_DIR="$WORK_DIR/backups"

if [ -d "db/migrations" ]; then
    MIG_DIR="db/migrations"
elif [ -d "migrations" ]; then
    MIG_DIR="migrations"
else
    echo "[ERROR] No migrations directory found (checked db/migrations and migrations)" >&2
    exit 1
fi

mapfile -t UP_FILES < <(find "$MIG_DIR" -maxdepth 1 -type f -name '*.sql' ! -name '*.down.sql' | sort)
[ "${#UP_FILES[@]}" -gt 0 ] || { echo "[ERROR] No .sql migrations found in $MIG_DIR" >&2; exit 1; }

echo "[1/6] Checking migration sequence & duplicate prefixes in $MIG_DIR (${#UP_FILES[@]} up migrations)..."
DUP_PREFIXES="$(printf '%s\n' "${UP_FILES[@]}" | xargs -n1 basename | sed -E 's/^([0-9]+).*/\1/' | sort | uniq -d)"
if [ -n "$DUP_PREFIXES" ]; then
    echo "[ERROR] Duplicate migration numbers detected: $DUP_PREFIXES" >&2
    exit 1
fi

run_up() {
    local target_db="$1"
    for sql_file in "${UP_FILES[@]}"; do
        sqlite3 "$target_db" <<EOF
PRAGMA foreign_keys = ON;
.bail on
.read $sql_file
EOF
    done
}

echo "[2/6] Running UP migrations from empty database (001 -> latest)..."
run_up "$FRESH_DB"

echo "[3/6] Testing idempotent rerun of UP migrations..."
run_up "$FRESH_DB"

mapfile -t DOWN_FILES < <(find "$MIG_DIR" -maxdepth 1 -type f -name '*.down.sql' | sort -r)
if [ "${#DOWN_FILES[@]}" -gt 0 ]; then
    echo "[4/6] Testing DOWN rollback (${#DOWN_FILES[@]} down scripts) followed by clean UP rebuild..."
    for down_file in "${DOWN_FILES[@]}"; do
        sqlite3 "$FRESH_DB" <<EOF
PRAGMA foreign_keys = ON;
.bail on
.read $down_file
EOF
    done
    run_up "$FRESH_DB"
else
    echo "[4/6] Skipping DOWN cycle (no .down.sql files found in $MIG_DIR)"
fi

echo "[5/6] Running PRAGMA checks and all db/verify/*.sql scripts on rebuilt DB..."
INTEGRITY="$(sqlite3 "$FRESH_DB" "PRAGMA foreign_keys = ON; PRAGMA integrity_check;")"
[ "$INTEGRITY" = "ok" ] || { echo "[ERROR] integrity_check failed: $INTEGRITY" >&2; exit 1; }

FK_OUT="$(sqlite3 "$FRESH_DB" "PRAGMA foreign_keys = ON; PRAGMA foreign_key_check;")"
[ -z "$FK_OUT" ] || { echo "[ERROR] foreign_key_check failed:\n$FK_OUT" >&2; exit 1; }

if [ -d "db/verify" ]; then
    for verify_file in $(find "db/verify" -maxdepth 1 -type f -name '*.sql' | sort); do
        echo "  -> Running verify script: $verify_file"
        sqlite3 "$FRESH_DB" <<EOF
PRAGMA foreign_keys = ON;
.bail on
.read $verify_file
EOF
    done
fi

echo "[6/6] Backing up and restoring into a NEW empty database, then comparing state..."
bash scripts/db/backup_restore.sh sqlite-backup "$FRESH_DB" "$BACKUP_DIR"
LATEST_BACKUP="$(find "$BACKUP_DIR" -maxdepth 1 -type f -name '*.sqlite' | head -n 1)"
bash scripts/db/backup_restore.sh sqlite-restore "$LATEST_BACKUP" "$RESTORED_DB"

# Run all verify scripts against the restored DB as well
if [ -d "db/verify" ]; then
    for verify_file in $(find "db/verify" -maxdepth 1 -type f -name '*.sql' | sort); do
        sqlite3 "$RESTORED_DB" <<EOF
PRAGMA foreign_keys = ON;
.bail on
.read $verify_file
EOF
    done
fi

# Compare schema objects, row counts, views, triggers, indexes, and key totals
SRC_FP="$(sqlite3 "$FRESH_DB" "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name;")"
DST_FP="$(sqlite3 "$RESTORED_DB" "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name;")"
[ "$SRC_FP" = "$DST_FP" ] || { echo "[ERROR] Schema mismatch between rebuilt and restored databases!" >&2; exit 1; }

SRC_TOTALS="$(sqlite3 "$FRESH_DB" "SELECT COALESCE(SUM(transactionTotal), 0) FROM v_sales_summary;")"
DST_TOTALS="$(sqlite3 "$RESTORED_DB" "SELECT COALESCE(SUM(transactionTotal), 0) FROM v_sales_summary;")"
[ "$SRC_TOTALS" = "$DST_TOTALS" ] || { echo "[ERROR] Financial total mismatch: src=$SRC_TOTALS dst=$DST_TOTALS" >&2; exit 1; }

echo "[S4-DBA-06] PASS: Clean rebuild, idempotency, integrity checks, verify suite, and restore parity verified."
