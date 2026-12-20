#!/usr/bin/env bash
# MediCore Backup & Restore Verification Script (Assessment 14)
set -euo pipefail

DB_URL="${DATABASE_URL:?DATABASE_URL must be set}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_FILE="${BACKUP_DIR}/medicore_${TIMESTAMP}.dump"
VERIFY_DB="${VERIFY_DB:-medicore_restore_verify}"

mkdir -p "${BACKUP_DIR}"
echo "[1/4] Creating compressed PostgreSQL custom-format backup..."
pg_dump --format=custom --no-owner --no-privileges --dbname="${DB_URL}" --file="${BACKUP_FILE}"
sha256sum "${BACKUP_FILE}" > "${BACKUP_FILE}.sha256"

echo "[2/4] Verifying backup checksum..."
sha256sum -c "${BACKUP_FILE}.sha256"

echo "[3/4] Restoring into isolated verification database: ${VERIFY_DB}..."
dropdb --if-exists "${VERIFY_DB}"
createdb "${VERIFY_DB}"
pg_restore --no-owner --no-privileges --dbname="${VERIFY_DB}" "${BACKUP_FILE}"

echo "[4/4] Running row-count sanity checks..."
psql --dbname="${VERIFY_DB}" -c "SELECT 'patients' AS tbl, count(*) FROM patients UNION ALL SELECT 'appointments', count(*) FROM appointments UNION ALL SELECT 'audit_logs', count(*) FROM audit_logs;"

echo "Backup and restore verification completed successfully: ${BACKUP_FILE}"
