# MediCore — Hospital, Appointment & Patient Care Management Platform (Project 03)

> **Educational Assessment Notice**: MediCore uses **100% synthetic patient data** and sandbox integrations. Do not enter real patient records, credentials, payment data, or use for medical diagnosis or treatment decisions.

## Live Project Links & Public Access

| Resource | Link | Notes |
| --- | --- | --- |
| **Live Web App (Permanent HTTPS)** | **https://medicore-web-8wr4.onrender.com** | Always-on Render deployment (Next.js 15 UI + single-origin `/api/v1/*` proxy) |
| **Live Express Core API & Docs** | **https://medicore-api-dj1j.onrender.com/api/v1/docs** | OpenAPI Explorer · Health: `/health/ready` · Metrics: `/metrics` |
| **Live FastAPI Analytics & Swagger** | **https://medicore-analytics-vzgl.onrender.com/docs** | FastAPI + Pydantic v2 operational analytics & retrieval |
| **GitHub Repository** | **https://github.com/suhana2312/medicore** | Full source code, Dockerfiles, migrations, tests, CI/CD, and docs |
| **One-Click Cloud Deploy (Render)** | **https://render.com/deploy?repo=https://github.com/suhana2312/medicore** | Deploys `medicore-web`, `medicore-api`, and `medicore-analytics` permanently via [`render.yaml`](render.yaml) |
| **OpenAPI 3.1 Specification** | [`docs/openapi.json`](docs/openapi.json) | Live explorer served at `/api/v1/docs` on the API server |
| **Postman Collection** | [`docs/postman_collection.json`](docs/postman_collection.json) | Ready-to-import collection covering all endpoints |
| **Project Report (PDF)** | [`docs/MediCore_Project_Report.pdf`](docs/MediCore_Project_Report.pdf) | Print-ready 4-page submission & assessment report with diagrams & CI proof |
| **15-Assessment Compliance Report** | [`docs/ASSESSMENT_COMPLIANCE_REPORT.md`](docs/ASSESSMENT_COMPLIANCE_REPORT.md) | Evidence matrix, executed test runs & transparent mock disclosures |

### Demo Sign-In Accounts (Synthetic Only)
Open the live link above and click any of the 7 quick-role cards (shared synthetic password: **`Medicore!2026`**):
- `admin@medicore.demo` — Hospital Administrator (audit logs, AI kill-switch, incident simulation)
- `dr.patel@medicore.demo` — Doctor (Cardiology)
- `nurse.maya@medicore.demo` — Nurse (Cardiology)
- `reception@medicore.demo` — Receptionist (registration, booking, waitlist)
- `lab@medicore.demo` — Laboratory Technician
- `billing@medicore.demo` — Billing Officer
- `patient.alice@medicore.demo` — Patient Portal (consent controls)

---

## Quick Start (Local Development)

### Prerequisites
- Node.js 20+ (`npm`)
- Python 3.11+
- Optional for full containerized stack: Docker Desktop / Docker Compose (PostgreSQL 16 + `pgvector` + Redis 7)

### 1. Environment Setup
```bash
cp .env.example .env
```

### 2. Run Express Core API (`apps/api`, port `4000`)
Uses `DATABASE_DRIVER=memory` (explicit deterministic synthetic store with exact constraint parity) when PostgreSQL is not running, or `DATABASE_DRIVER=postgres` with `DATABASE_URL` pointing to PostgreSQL 16 + `pgvector`.
```bash
cd apps/api
npm install
npm run dev
```

### 3. Run Python Analytics & AI Retrieval Service (`services/analytics`, port `8000`)
```bash
cd services/analytics
pip install -r requirements.txt
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

### 4. Run Next.js Role-Based Frontend (`apps/web`, port `3000`)
```bash
cd apps/web
npm install
npm run dev
```
Open `http://localhost:3000` and click any of the **7 synthetic demo role accounts** (demo password: `Medicore!2026`):
- `admin@medicore.demo` — Hospital Administrator
- `dr.patel@medicore.demo` — Doctor (Cardiology)
- `nurse.maya@medicore.demo` — Nurse (Cardiology)
- `reception@medicore.demo` — Receptionist
- `lab@medicore.demo` — Laboratory Technician
- `billing@medicore.demo` — Billing Officer
- `patient.alice@medicore.demo` — Patient Portal (consents granted)

### 5. Run Full Containerized Stack (PostgreSQL `pgvector` + Redis + All Services)
```bash
docker compose up --build
# Staging / Prod overrides:
docker compose -f docker-compose.yml -f docker-compose.staging.yml up -d
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
```

---

## Verification, Tests & AI Evaluation Commands

```bash
# Express API: typecheck, Vitest + Supertest suite, AI golden eval gate, build
cd apps/api && npm run typecheck && npm test && npm run eval:ai && npm run build

# Next.js Web UI: typecheck, Vitest unit tests, production build
cd apps/web && npm run typecheck && npm test && npm run build

# Python Analytics & AI Pipeline: unit + ASGI tests + benchmark
python services/analytics/tests/test_analytics.py
python services/analytics/app/benchmark.py
```

---

## Mapping of All 15 Mandatory Assessments & AI Extensions

| # | Assessment | Key Deliverables |
| --- | --- | --- |
| 01 | Healthcare role-based frontend + AI UX | `apps/web/src/components/Dashboard.tsx`, `LoginScreen.tsx`, `AiAssistantDrawer.tsx` (7 roles, SSE streaming, abort cancel, citations, feedback, HITL queue) |
| 02 | Hospital backend APIs + LLM orchestration | `apps/api/src/app.ts`, `ai/llmProvider.ts` (OpenAI-compatible + mock provider, prompt versions, metadata logging, correlation IDs) |
| 03 | Clinical relational DB + pgvector RAG | `db/migrations/001_core_clinical_schema.sql`, `002_ai_pgvector_and_agent_schema.sql`, `store/memoryStore.ts`, `store/embeddings.ts` |
| 04 | Clinical data security + AI safety | `middleware/auth.ts` (scrypt, rotating refresh w/ reuse detection, RBAC, anti-IDOR, consent enforcement, append-only audit logs), `ai/safety.ts` |
| 05 | Python clinical data processing + AI pipeline | `services/analytics/app/pipeline.py`, `data/v1/`, `benchmark.py` (unit validation, DLQ, dedup, resumable checkpoints, chunking/embeddings) |
| 06 | FastAPI clinical analytics + AI retrieval | `services/analytics/app/main.py` (utilization, wait-time, lab TAT, population summary, diagnosis refusal, bounded concurrency) |
| 07 | Appointment & care workflow engine + Agent | `services/workflow.ts` (state machines, `EXCLUDE USING gist` overlap prevention, waitlist promotion, allergy checks), `agent/orchestrator.ts` (HITL approvals) |
| 08 | Healthcare interoperability + MCP tools | `services/fhir.ts` (R4 mock + HMAC webhook), `mcp/toolRegistry.ts`, `mcp/stdioServer.ts`, retry-safe notification outbox |
| 09 | Docker healthcare environment + AI runtime | `docker-compose*.yml`, `apps/*/Dockerfile`, `services/analytics/Dockerfile` (non-root, health checks, private DB net, resource limits) |
| 10 | Git & clinical change review + prompt versioning | `.github/CODEOWNERS`, `PULL_REQUEST_TEMPLATE.md`, `ISSUE_TEMPLATE/`, `prompts/registry.json` (versioned prompts + rollback) |
| 11 | Healthcare CI/CD + AI quality gates | `.github/workflows/ci.yml` (typecheck, tests, migration up/down checks, deterministic AI eval gate, audit, docker build, approval-gated staging) |
| 12 | Privacy & workflow testing + AI eval harness | `apps/api/src/api.test.ts`, `services/analytics/tests/test_analytics.py`, `evals/golden_dataset.json`, `apps/api/src/ai/evalRunner.ts` |
| 13 | Healthcare API docs + AI/agent docs | `docs/openapi.json`, `docs/postman_collection.json`, `docs/architecture.md`, live `/api/v1/openapi.json` |
| 14 | Secure hospital deployment + AI observability | `infra/nginx/nginx.conf`, `db/scripts/backup_and_restore_check.*`, `docs/deployment-and-runbook.md`, `/health/*`, `/metrics` |
| 15 | Healthcare incident simulation + AI resilience | `docs/incident-reports/README.md`, `/api/v1/admin/incidents` (DB outage, AI outage, runaway loop, IDOR, overlap, lab mismatch) |

---

## Documentation Index
- [Architecture, ER Diagram & Agent Sequence](docs/architecture.md)
- [AI Governance, Threat Model & Mock vs. Live Matrix](docs/ai-governance.md)
- [Deployment, Secrets, Backups & Runbook](docs/deployment-and-runbook.md)
- [Incident Simulation Reports (INC-01 – INC-AI-01)](docs/incident-reports/README.md)
- [OpenAPI 3.1 Specification](docs/openapi.json)
- [Postman Collection](docs/postman_collection.json)
- [Prompt Registry](prompts/registry.json)
