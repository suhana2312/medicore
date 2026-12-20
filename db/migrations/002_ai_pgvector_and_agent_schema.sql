-- MediCore Migration 002: AI-Ready Data Model, pgvector Embeddings & Agent Checkpoints
-- Extends PostgreSQL for grounded, tenant/role/consent-aware retrieval and HITL approvals.

CREATE EXTENSION IF NOT EXISTS vector;

-- 1. Source Documents Registry (lifecycle, retention, consent scope, tenant/role isolation)
CREATE TABLE ai_documents (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  source_type     TEXT NOT NULL CHECK (source_type IN ('policy', 'sop', 'patient_summary', 'lab_reference', 'faq')),
  source_id       TEXT NOT NULL,
  title           TEXT NOT NULL,
  patient_id      UUID REFERENCES patients(id) ON DELETE CASCADE,
  allowed_roles   TEXT[] NOT NULL DEFAULT ARRAY['admin','doctor','nurse'],
  consent_scope   TEXT CHECK (consent_scope IN ('ai_assistance', 'clinical_records')),
  retention_until TIMESTAMPTZ,
  content_hash    TEXT NOT NULL,
  version         INTEGER NOT NULL DEFAULT 1,
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'deleted')),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, source_type, source_id)
);
CREATE INDEX idx_ai_docs_filter ON ai_documents (tenant_id, status, source_type);

-- 2. Embedded Chunks (pgvector cosine similarity + metadata filtering)
CREATE TABLE ai_document_chunks (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  document_id       UUID NOT NULL REFERENCES ai_documents(id) ON DELETE CASCADE,
  chunk_index       INTEGER NOT NULL,
  content           TEXT NOT NULL,
  metadata          JSONB NOT NULL DEFAULT '{}'::jsonb,
  embedding         vector(16) NOT NULL,
  embedding_version TEXT NOT NULL DEFAULT 'deterministic-v1',
  access_scope      TEXT NOT NULL DEFAULT 'hospital_staff',
  revoked_at        TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (document_id, chunk_index, embedding_version)
);
CREATE INDEX idx_ai_chunks_tenant_active ON ai_document_chunks (tenant_id, embedding_version) WHERE revoked_at IS NULL;
-- IVFFlat / HNSW index for vector search in production datasets:
-- CREATE INDEX idx_ai_chunks_embedding ON ai_document_chunks USING hnsw (embedding vector_cosine_ops);

-- 3. Versioned Prompts Registry
CREATE TABLE ai_prompt_versions (
  prompt_id         TEXT NOT NULL,
  version           TEXT NOT NULL,
  owner             TEXT NOT NULL,
  system_template   TEXT NOT NULL,
  change_rationale  TEXT NOT NULL,
  is_active         BOOLEAN NOT NULL DEFAULT FALSE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (prompt_id, version)
);

-- 4. AI Request Metadata (NO raw secrets or unredacted PHI)
CREATE TABLE ai_requests (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  correlation_id      TEXT NOT NULL,
  tenant_id           TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  user_id             UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  user_role           TEXT NOT NULL,
  prompt_id           TEXT NOT NULL,
  prompt_version      TEXT NOT NULL,
  provider            TEXT NOT NULL,
  model               TEXT NOT NULL,
  input_tokens        INTEGER NOT NULL DEFAULT 0,
  output_tokens       INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd  NUMERIC(10, 6) NOT NULL DEFAULT 0,
  latency_ms          INTEGER NOT NULL DEFAULT 0,
  status              TEXT NOT NULL CHECK (status IN ('ok', 'degraded', 'blocked', 'error')),
  fallback_used       BOOLEAN NOT NULL DEFAULT FALSE,
  citation_count      INTEGER NOT NULL DEFAULT 0,
  error_code          TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_ai_requests_tenant_time ON ai_requests (tenant_id, created_at DESC);

-- 5. User Feedback & Corrections
CREATE TABLE ai_feedback (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  request_id      UUID NOT NULL REFERENCES ai_requests(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating          TEXT NOT NULL CHECK (rating IN ('up', 'down')),
  correction_note TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. Stateful Agent Runs & Checkpoints
CREATE TABLE agent_runs (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  user_id           UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  user_role         TEXT NOT NULL,
  correlation_id    TEXT NOT NULL,
  current_state     TEXT NOT NULL,
  iteration_count   INTEGER NOT NULL DEFAULT 0,
  max_iterations    INTEGER NOT NULL DEFAULT 6,
  status            TEXT NOT NULL CHECK (status IN ('running', 'awaiting_approval', 'completed', 'escalated', 'failed', 'cancelled')),
  checkpoint_json   JSONB NOT NULL DEFAULT '{}'::jsonb,
  escalated_reason  TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Human-in-the-Loop Approvals for Consequential Actions
CREATE TABLE agent_approvals (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  run_id              UUID NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  tool_name           TEXT NOT NULL,
  sanitized_args_json JSONB NOT NULL,
  proposed_summary    TEXT NOT NULL,
  status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
  requested_by        UUID NOT NULL REFERENCES users(id),
  decided_by          UUID REFERENCES users(id),
  decision_note       TEXT,
  idempotency_key     TEXT NOT NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at          TIMESTAMPTZ,
  UNIQUE (tenant_id, idempotency_key)
);

-- 8. MCP Tool Execution Audit
CREATE TABLE mcp_tool_audit (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  correlation_id  TEXT NOT NULL,
  actor_id        UUID NOT NULL,
  actor_role      TEXT NOT NULL,
  tool_name       TEXT NOT NULL,
  access_mode     TEXT NOT NULL CHECK (access_mode IN ('read', 'write')),
  status          TEXT NOT NULL CHECK (status IN ('ok', 'denied', 'error', 'approval_required')),
  duration_ms     INTEGER NOT NULL DEFAULT 0,
  error_code      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
