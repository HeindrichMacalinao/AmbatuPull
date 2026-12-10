#!/usr/bin/env bash
# [S4-DBA-06] Database Backup & Restore Utility (SQLite & PostgreSQL / Supabase)
# Security & Safety:
#   - Never overwrites a live target database in-place without an explicit backup/staging check.
#   - Restores PostgreSQL dumps into a fresh, isolated target database (or schema-verified test instance).
#   - Never hardcodes credentials; reads DATABASE_URL / TARGET_DATABASE_URL from environment.
#   - Enforces restrictive file permissions (chmod 600) on backup artifacts; keep backups/ out of Git.
#
# Usage:
#   ./scripts/db/backup_restore.sh sqlite-backup  [db_path] [backup_dir]
#   ./scripts/db/backup_restore.sh sqlite-restore <backup_file> <new_target_db_path>
#   ./scripts/db/backup_restore.sh pg-backup      [backup_dir]          (uses $DATABASE_URL)
#   ./scripts/db/backup_restore.sh pg-restore     <dump_file>           (uses $TARGET_DATABASE_URL)

set -euo pipefail
umask 077

MODE="${1:-}"
TS="$(date -u +%Y%m%dT%H%M%SZ)"

log() {
    printf '[%s] [S4-DBA-06] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

die() {
    printf '[ERROR] %s\n' "$*" >&2
    exit 1
}

native_path() {
    local path="$1"
    if command -v cygpath >/dev/null 2>&1; then
        cygpath -m "$path"
    else
        printf '%s' "$path"
    fi
}

verify_sqlite_integrity() {
    local db_file="$1"
    [ -f "$db_file" ] || die "SQLite database not found: $db_file"

    local integrity_out fk_out
    integrity_out="$(sqlite3 "$db_file" "PRAGMA foreign_keys = ON; PRAGMA integrity_check;")"
    [ "$integrity_out" = "ok" ] || die "PRAGMA integrity_check failed on $db_file: $integrity_out"

    fk_out="$(sqlite3 "$db_file" "PRAGMA foreign_keys = ON; PRAGMA foreign_key_check;")"
    [ -z "$fk_out" ] || die "PRAGMA foreign_key_check violations on $db_file:\n$fk_out"

    log "Verified SQLite integrity_check=ok and zero foreign_key_check violations on $db_file"
}

verify_pg_health() {
    local db_url="$1"
    psql "$db_url" -v ON_ERROR_STOP=1 -q <<'SQL'
DO $$
DECLARE
    v_invalid_idx int;
    v_unvalidated_con int;
BEGIN
    SELECT COUNT(*) INTO v_invalid_idx
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND NOT i.indisvalid;

    IF v_invalid_idx > 0 THEN
        RAISE EXCEPTION 'Found % invalid index(es) in public schema', v_invalid_idx;
    END IF;

    SELECT COUNT(*) INTO v_unvalidated_con
    FROM pg_constraint con
    JOIN pg_namespace n ON n.oid = con.connamespace
    WHERE n.nspname = 'public' AND NOT con.convalidated;

    IF v_unvalidated_con > 0 THEN
        RAISE EXCEPTION 'Found % unvalidated constraint(s) in public schema', v_unvalidated_con;
    END IF;
END $$;
SQL
    log "Verified PostgreSQL public schema has 0 invalid indexes and 0 unvalidated constraints"
}

case "$MODE" in
    sqlite-backup)
        DB_PATH="${2:-db/hope_erp.sqlite}"
        BACKUP_DIR="${3:-backups/sqlite}"
        mkdir -p "$BACKUP_DIR"
        verify_sqlite_integrity "$DB_PATH"

        OUT_FILE="$BACKUP_DIR/hope_erp_${TS}.sqlite"
        # Uses SQLite online backup API (.backup), never raw file copy
        OUT_FILE_NATIVE="$(native_path "$OUT_FILE")"
        sqlite3 "$DB_PATH" ".backup '$OUT_FILE_NATIVE'"
        chmod 600 "$OUT_FILE"
        sha256sum "$OUT_FILE" > "${OUT_FILE}.sha256"
        chmod 600 "${OUT_FILE}.sha256"
        verify_sqlite_integrity "$OUT_FILE"
        log "SQLite backup created and verified: $OUT_FILE"
        ;;

    sqlite-restore)
        BACKUP_FILE="${2:-}"
        TARGET_DB="${3:-}"
        [ -n "$BACKUP_FILE" ] && [ -n "$TARGET_DB" ] || die "Usage: $0 sqlite-restore <backup_file> <new_target_db_path>"
        [ -f "$BACKUP_FILE" ] || die "Backup file not found: $BACKUP_FILE"
        [ ! -e "$TARGET_DB" ] || die "Refusing to overwrite existing database '$TARGET_DB'. Provide a new empty target path."

        [ -f "${BACKUP_FILE}.sha256" ] || die "Checksum sidecar not found: ${BACKUP_FILE}.sha256"
        sha256sum -c "${BACKUP_FILE}.sha256"

        mkdir -p "$(dirname "$TARGET_DB")"
        TMP_RESTORE="${TARGET_DB}.restoring.${TS}"
        BACKUP_FILE_NATIVE="$(native_path "$BACKUP_FILE")"
        sqlite3 "$TMP_RESTORE" ".restore '$BACKUP_FILE_NATIVE'"
        verify_sqlite_integrity "$TMP_RESTORE"
        mv "$TMP_RESTORE" "$TARGET_DB"
        chmod 600 "$TARGET_DB"
        log "SQLite restore verified into new database: $TARGET_DB"
        ;;

    pg-backup)
        BACKUP_DIR="${2:-backups/postgres}"
        [ -n "${DATABASE_URL:-}" ] || die "DATABASE_URL environment variable must be set (never pass credentials as CLI args)"
        mkdir -p "$BACKUP_DIR"

        verify_pg_health "$DATABASE_URL"
        OUT_FILE="$BACKUP_DIR/hope_erp_pg_${TS}.dump"
        pg_dump --format=custom --no-owner --no-privileges --schema=public --file="$OUT_FILE" "$DATABASE_URL"
        chmod 600 "$OUT_FILE"
        sha256sum "$OUT_FILE" > "${OUT_FILE}.sha256"
        chmod 600 "${OUT_FILE}.sha256"
        pg_restore --list "$OUT_FILE" > /dev/null
        log "PostgreSQL custom-format backup created and verified: $OUT_FILE"
        ;;

    pg-restore)
        DUMP_FILE="${2:-}"
        [ -n "$DUMP_FILE" ] || die "Usage: $0 pg-restore <dump_file> (with TARGET_DATABASE_URL set in environment)"
        [ -n "${TARGET_DATABASE_URL:-}" ] || die "TARGET_DATABASE_URL environment variable must be set"
        [ -f "$DUMP_FILE" ] || die "Dump file not found: $DUMP_FILE"

        [ -f "${DUMP_FILE}.sha256" ] || die "Checksum sidecar not found: ${DUMP_FILE}.sha256"
        sha256sum -c "${DUMP_FILE}.sha256"

        # Refuse restore if TARGET_DATABASE_URL already contains application tables
        EXISTING_TABLES="$(psql "$TARGET_DATABASE_URL" -Atc "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE';")"
        [ "$EXISTING_TABLES" = "0" ] || die "Refusing pg-restore: target database public schema is not empty ($EXISTING_TABLES tables found). Use a fresh empty test database."

        pg_restore --no-owner --no-privileges --single-transaction --schema=public --dbname="$TARGET_DATABASE_URL" "$DUMP_FILE"
        psql "$TARGET_DATABASE_URL" -v ON_ERROR_STOP=1 -c "ANALYZE;"
        verify_pg_health "$TARGET_DATABASE_URL"
        log "PostgreSQL restore into empty target database verified successfully"
        ;;

    *)
        die "Invalid mode '$MODE'. Expected: sqlite-backup | sqlite-restore | pg-backup | pg-restore"
        ;;
esac
