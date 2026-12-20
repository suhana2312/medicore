# MediCore Deployment, Operations & Backup Runbook (Assessment 14)

## 1. Environment Matrix
- **Local**: `docker compose up --build` (uses `.env` copied from `.env.example`, `AI_PROVIDER=mock`)
- **Staging**: `docker compose -f docker-compose.yml -f docker-compose.staging.yml up -d`
- **Production-like**: `docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d`
  - Terminates TLS 1.2/1.3 at Nginx (`infra/nginx/nginx.conf`) with HSTS & security headers.
  - Exposes **only** ports `80/443`. PostgreSQL, Redis, API, Web, and Analytics stay private on internal networks.
  - `DATABASE_DRIVER=postgres` enforced; startup fails if dev JWT secrets are detected in `APP_ENV=production`.

## 2. Secrets Management
- Never commit `.env`, `*.pem`, `*.key`, or service account keys.
- Inject secrets via cloud secret manager (AWS Secrets Manager / GCP Secret Manager / Vault) or GitHub Environment Secrets.
- Rotate `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, and `FHIR_WEBHOOK_SECRET` every 90 days.

## 3. Backups, Restore Validation & Audit Retention
- Run nightly compressed `pg_dump --format=custom` with SHA-256 checksum:
  - Linux/CI: `./db/scripts/backup_and_restore_check.sh`
  - Windows: `./db/scripts/backup_and_restore_check.ps1`
- Audit logs (`audit_logs`) are protected by a PostgreSQL trigger (`trg_audit_logs_immutable`) blocking `UPDATE`/`DELETE`. Retain cold archives for minimum 7 years (policy-dependent in real deployments).

## 4. Observability & Alert Thresholds
| Metric | Alert Threshold | Response |
| --- | --- | --- |
| `/health/ready` != `200` | > 2 consecutive checks (1m) | Check DB connectivity, inspect `correlationId` logs |
| `medicore_ai_cost_usd_total` | > 80% daily budget | Review `/api/v1/ai/requests`, toggle kill switch if anomaly |
| `medicore_ai_fallback_total` | > 5 in 5 minutes | Check upstream LLM latency/status; verify snippet fallback active |
| `medicore_auth_denied_total` | Spike > 20/min | Inspect `audit_logs` for IDOR/credential stuffing |
| `medicore_queue_depth` | > 100 pending > 15m | Inspect dead-letter outbox and SMTP sandbox health |

## 5. Incident Contacts (Synthetic Example Roster)
- **Primary On-Call (Platform SRE)**: `oncall-platform@medicore.demo`
- **Security & Privacy Officer**: `security@medicore.demo`
- **AI Safety Lead**: `ai-safety@medicore.demo`
- **Clinical Operations Liaison**: `clinical-ops@medicore.demo`
