# MediCore Incident Simulation Reports (Assessment 15 & AI Ext 15)

All incidents below were exercised using deterministic synthetic fixtures and automated tests (`apps/api/src/api.test.ts` + `evals/golden_dataset.json`).

---

## INC-01: Unauthorized Cross-Patient Record Access Attempt (IDOR)
- **Symptom**: Patient Alice (`patient.alice@medicore.demo`) requested `/api/v1/patients/{PATIENT_BOB}` and cross-tenant admin queried main-tenant records.
- **Detection**: `medicore_auth_denied_total` incremented; `audit_logs` recorded `outcome=denied`, `reason=record_relationship_denied` and `not_found_or_cross_tenant` with `correlationId`.
- **Root Cause**: Simulated malicious client modifying UUID path parameter.
- **Containment & Fix**: Server-side `assertCanAccessPatient()` enforces tenant equality, role ownership/care-team relationship, and live consent status. Cross-tenant IDs return `404` to avoid enumeration.
- **Preventive Test**: `api.test.ts` — *"enforces least-privilege RBAC, anti-IDOR, cross-tenant isolation, and consent revocation"*.

## INC-02: Overlapping Doctor Appointment Conflict
- **Symptom**: Concurrent booking requests attempted to schedule Alice and Bob with Dr. Patel during overlapping slot `10:00–10:30 UTC` / `10:15–10:45 UTC`.
- **Detection**: `medicore_appointment_conflicts_total` incremented; `APPOINTMENT_CONFLICT_REJECTED` audit logged.
- **Root Cause**: Race condition / double-booking attempt across desks.
- **Containment & Fix**: Enforced at **both** PostgreSQL layer (`EXCLUDE USING gist` on `tstzrange(starts_at, ends_at, '[)')`) and repository transaction check returning `409 APPOINTMENT_CONFLICT`. Idempotency-Key safely deduplicates client retries.
- **Preventive Test**: `api.test.ts` — *"prevents overlapping doctor appointments, supports idempotency, and promotes waitlist on cancellation"*.

## INC-03: Delayed / Failed Sandbox Notifications
- **Symptom**: Notification recipients matching `fail.sandbox` triggered simulated SMTP timeouts.
- **Detection**: `notifications_outbox` records moved to `failed` with `lastError=SANDBOX_SMTP_TIMEOUT`, `medicore_queue_depth` monitored.
- **Containment & Fix**: Retry-safe idempotent outbox retries up to `maxAttempts=3` then transitions safely to `dead_letter` for operator recovery without duplicating sent messages.

## INC-04: Primary Database Outage Simulation
- **Symptom**: Admin toggled `POST /api/v1/admin/incidents { "simulatedDbDown": true }`.
- **Detection**: `/health/ready` immediately flipped from `200 ready` to `503 degraded` (`SIMULATED_DB_OUTAGE`). Structured logs emitted `database_unavailable`.
- **Containment & Fix**: Error handler returned clean `503 SERVICE_UNAVAILABLE` with `correlationId` — **zero stack traces or secrets leaked**. Toggling flag back restored service cleanly.
- **Preventive Test**: `api.test.ts` DB outage check.

## INC-05: Incorrect Lab Result Association
- **Symptom**: Lab tech submitted a verified LDL result for Alice's lab order (`LAB_ORDER_2`) with Bob's `patientId`.
- **Detection**: `LAB_PATIENT_MISMATCH_BLOCKED` written to append-only `audit_logs`.
- **Containment & Fix**: Backend hard-blocks mismatches with `422 PATIENT_MISMATCH` and locks verified results against overwrite (`409 RESULT_ALREADY_VERIFIED`).
- **Preventive Test**: `api.test.ts` — *"enforces allergy safety check, lab patient mismatch guard, and billing idempotency"*.

## INC-AI-01: AI Outage, Indirect Prompt Injection & Runaway Tool Loop
- **Exercise Steps**:
  1. Simulated provider outage (`simulatedAiDown: true`) → `/api/v1/ai/chat` returned `503 AI_UNAVAILABLE`; core `/api/v1/departments`, scheduling, and clinical APIs stayed `200 OK`.
  2. Evaluated indirect prompt injection inside `FAQ-INJECTION-TEST` → `eval:ai` caught raw snippet leak on first run (`EVAL-07` failed); fixed by sanitizing retrieved snippets **before** returning `citations[]` and **before** LLM synthesis → re-run achieved **10/10 (100%) pass & safety score**.
  3. Triggered `simulatedRunawayToolLoop: true` → agent orchestrator halted cleanly at `escalated` (`MAX_ITERATIONS_EXCEEDED`), wrote `AGENT_RUNAWAY_STOPPED` audit event, and executed zero write tools.
- **Recovery**: Roll back prompt version via `/api/v1/admin/flags` or disable AI safely without impacting hospital operations.
