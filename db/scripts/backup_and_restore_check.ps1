# MediCore Backup & Restore Verification Script (Windows PowerShell)
param(
  [string]$DatabaseUrl = $env:DATABASE_URL,
  [string]$BackupDir = ".\backups",
  [string]$VerifyDb = "medicore_restore_verify"
)

$ErrorActionPreference = "Stop"
if (-not $DatabaseUrl) {
  throw "DATABASE_URL must be set via env or -DatabaseUrl parameter."
}

New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
$timestamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddTHHmmssZ")
$backupFile = Join-Path $BackupDir "medicore_$timestamp.dump"

Write-Host "[1/4] Creating PostgreSQL backup -> $backupFile"
pg_dump --format=custom --no-owner --no-privileges --dbname="$DatabaseUrl" --file="$backupFile"
if ($LASTEXITCODE -ne 0) { throw "pg_dump failed" }

$hash = (Get-FileHash -Algorithm SHA256 $backupFile).Hash
"$hash  $backupFile" | Out-File -Encoding ascii "$backupFile.sha256"

Write-Host "[2/4] Verifying archive listing with pg_restore --list"
pg_restore --list "$backupFile" | Select-Object -First 20 | Out-Null
if ($LASTEXITCODE -ne 0) { throw "pg_restore --list failed" }

Write-Host "[3/4] Restoring into verification database: $VerifyDb"
dropdb --if-exists "$VerifyDb"
createdb "$VerifyDb"
pg_restore --no-owner --no-privileges --dbname="$VerifyDb" "$backupFile"

Write-Host "[4/4] Running sanity count check"
psql --dbname="$VerifyDb" -c "SELECT 'patients' AS tbl, count(*) FROM patients UNION ALL SELECT 'appointments', count(*) FROM appointments UNION ALL SELECT 'audit_logs', count(*) FROM audit_logs;"
Write-Host "Backup and restore verification completed: $backupFile"
