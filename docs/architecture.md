# MediCore Architecture & Diagrams

## 1. High-Level System Architecture

```mermaid
flowchart LR
  User["Browser (7 Roles)"] -->|"HTTPS / TLS"| Nginx["Nginx Reverse Proxy"]
  Nginx --> Web["Next.js 15 UI (apps/web)"]
  Nginx --> API["Express Core API (apps/api)"]
  Web -->|"REST + SSE + JWT"| API
  API --> PG["PostgreSQL 16 + pgvector (private_data_net)"]
  API --> Redis["Redis 7 Queue / Cache (private_data_net)"]
  API --> Analytics["FastAPI Analytics & AI Retrieval (services/analytics)"]
  API --> FHIR["FHIR R4 Mock / Exchange"]
  API --> Notify["Email / SMS Sandbox Outbox"]
  API --> LLM["Provider-Agnostic LLM (Mock or OpenAI-compatible)"]
```

## 2. Entity Relationship Diagram (Core Clinical + AI Schema)

```mermaid
erDiagram
  TENANTS ||--o{ DEPARTMENTS : contains
  TENANTS ||--o{ USERS : scopes
  TENANTS ||--o{ PATIENTS : scopes
  USERS ||--o| STAFF_PROFILES : has
  PATIENTS ||--o{ APPOINTMENTS : books
  USERS ||--o{ APPOINTMENTS : provides
  APPOINTMENTS ||--o| ENCOUNTERS : starts
  ENCOUNTERS ||--o{ DIAGNOSES : records
  ENCOUNTERS ||--o{ PRESCRIPTIONS : orders
  ENCOUNTERS ||--o{ LAB_ORDERS : orders
  LAB_ORDERS ||--o| LAB_RESULTS : produces
  PATIENTS ||--o{ INVOICES : billed
  INVOICES ||--o{ PAYMENTS : paid_by
  PATIENTS ||--o{ CONSENTS : grants
  PATIENTS ||--o{ AI_DOCUMENTS : scoped_to
  AI_DOCUMENTS ||--o{ AI_DOCUMENT_CHUNKS : embedded_as
  AGENT_RUNS ||--o{ AGENT_APPROVALS : gates
```

## 3. Bounded Stateful Agent & Tool-Call Sequence Diagram

```mermaid
sequenceDiagram
  participant U as Authenticated User
  participant API as Express API / Agent
  participant RAG as Tenant/Role/Consent RAG
  participant GATE as Policy & HITL Gate
  participant MCP as Allowlisted MCP Tool
  participant AUD as Append-Only Audit Log

  U->>API: POST /api/v1/agent/runs (goal + optional action)
  API->>API: classify_intent (prompt-injection check)
  API->>RAG: authorize_and_retrieve (filter tenant, role, consent, revoked)
  RAG-->>API: Sanitized citation chunks
  API->>GATE: policy_gate (read vs write tool?)
  alt Write Action Proposed
    GATE->>AUD: Log AGENT_APPROVAL_REQUESTED
    GATE-->>U: 201 awaiting_approval (checkpoint persisted)
    U->>API: POST /agent/approvals/:id/decision (approved/rejected)
    API->>MCP: execute_tools (idempotencyKey + RBAC re-check)
    MCP-->>API: Execution result
    API->>AUD: Log AGENT_APPROVAL_EXECUTED
    API-->>U: 200 completed
  else Read-Only Query
    API-->>U: 201 completed with cited summary
  end
```

## 4. Service Data Ownership Boundaries
| Service | Owns (System of Record) | Does NOT Own |
| --- | --- | --- |
| PostgreSQL 16 + pgvector | All clinical entities, consents, audit logs, AI chunks, agent checkpoints | Ephemeral browser state |
| Express API (`apps/api`) | Auth/RBAC, business rules, state machines, FHIR mapping, MCP/Agent orchestration | Heavy batch CSV analytics |
| Python Service (`services/analytics`) | Synthetic CSV validation pipeline, DLQ quarantine, utilization/TAT analytics, retrieval benchmarks | Core clinical CRUD writes |
| Next.js UI (`apps/web`) | Role-based rendering, forms, modals, SSE streaming AI drawer | Security enforcement (server-enforced!) |
