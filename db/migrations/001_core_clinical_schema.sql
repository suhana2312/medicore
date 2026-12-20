-- MediCore Migration 001: Core Clinical & Hospital Operations Schema
-- PostgreSQL 16+ (requires btree_gist for exclusion constraints preventing double-booking)

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- 1. Tenants (strict multi-tenant isolation)
CREATE TABLE tenants (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  slug            TEXT NOT NULL UNIQUE,
  timezone        TEXT NOT NULL DEFAULT 'UTC',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Departments
CREATE TABLE departments (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  code            TEXT NOT NULL,
  name            TEXT NOT NULL,
  description     TEXT,
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, code)
);

-- 3. Users & Roles
CREATE TABLE users (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  email           TEXT NOT NULL,
  password_hash   TEXT NOT NULL,
  full_name       TEXT NOT NULL,
  role            TEXT NOT NULL CHECK (role IN (
    'patient', 'receptionist', 'doctor', 'nurse', 'lab_tech', 'billing', 'admin'
  )),
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  failed_logins   INTEGER NOT NULL DEFAULT 0,
  locked_until    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, email)
);
CREATE INDEX idx_users_tenant_role ON users (tenant_id, role);

-- 4. Refresh tokens (rotation + revocation)
CREATE TABLE refresh_tokens (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id       UUID NOT NULL,
  token_hash      TEXT NOT NULL UNIQUE,
  expires_at      TIMESTAMPTZ NOT NULL,
  revoked_at      TIMESTAMPTZ,
  replaced_by_id  UUID REFERENCES refresh_tokens(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_refresh_tokens_user ON refresh_tokens (user_id) WHERE revoked_at IS NULL;

-- 5. Staff Profiles
CREATE TABLE staff_profiles (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  user_id         UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  department_id   UUID NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  specialty       TEXT,
  license_number  TEXT,
  timezone        TEXT NOT NULL DEFAULT 'UTC',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_staff_dept ON staff_profiles (tenant_id, department_id);

-- 6. Patients
CREATE TABLE patients (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  user_id           UUID UNIQUE REFERENCES users(id) ON DELETE SET NULL,
  mrn               TEXT NOT NULL,
  full_name         TEXT NOT NULL,
  date_of_birth     DATE NOT NULL,
  sex               TEXT NOT NULL CHECK (sex IN ('female', 'male', 'other', 'unknown')),
  phone             TEXT,
  email             TEXT,
  address           TEXT,
  emergency_contact TEXT,
  blood_group       TEXT,
  allergies         JSONB NOT NULL DEFAULT '[]'::jsonb,
  primary_doctor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  department_id     UUID REFERENCES departments(id) ON DELETE SET NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, mrn)
);
CREATE INDEX idx_patients_tenant_doctor ON patients (tenant_id, primary_doctor_id);
CREATE INDEX idx_patients_tenant_name ON patients (tenant_id, lower(full_name));

-- 7. Provider Availability
CREATE TABLE provider_availability (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  provider_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day_of_week     SMALLINT NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  start_time_local TIME NOT NULL,
  end_time_local  TIME NOT NULL,
  slot_minutes    INTEGER NOT NULL DEFAULT 30 CHECK (slot_minutes BETWEEN 10 AND 120),
  timezone        TEXT NOT NULL DEFAULT 'UTC',
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  CHECK (end_time_local > start_time_local)
);
CREATE INDEX idx_availability_provider ON provider_availability (tenant_id, provider_id, day_of_week);

-- 8. Appointments (with exclusion constraint preventing overlapping doctor slots!)
CREATE TABLE appointments (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  patient_id      UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  provider_id     UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  department_id   UUID NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  starts_at       TIMESTAMPTZ NOT NULL,
  ends_at         TIMESTAMPTZ NOT NULL,
  timezone        TEXT NOT NULL DEFAULT 'UTC',
  reason          TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN (
    'scheduled', 'checked_in', 'in_progress', 'completed', 'cancelled', 'no_show'
  )),
  cancellation_reason TEXT,
  idempotency_key TEXT,
  version         INTEGER NOT NULL DEFAULT 1,
  created_by      UUID NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ends_at > starts_at),
  CONSTRAINT no_overlapping_provider_appointments EXCLUDE USING gist (
    tenant_id WITH =,
    provider_id WITH =,
    tstzrange(starts_at, ends_at, '[)') WITH &&
  ) WHERE (status NOT IN ('cancelled', 'no_show'))
);
CREATE UNIQUE INDEX idx_appointments_idem ON appointments (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX idx_appointments_provider_time ON appointments (tenant_id, provider_id, starts_at DESC);
CREATE INDEX idx_appointments_patient_time ON appointments (tenant_id, patient_id, starts_at DESC);

-- 9. Waitlist Entries
CREATE TABLE waitlist_entries (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  patient_id        UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  provider_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  department_id     UUID NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  preferred_after   TIMESTAMPTZ NOT NULL,
  preferred_before  TIMESTAMPTZ NOT NULL,
  priority          SMALLINT NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 5),
  reason            TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'offered', 'booked', 'expired', 'cancelled')),
  offered_slot_at   TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (preferred_before > preferred_after)
);
CREATE INDEX idx_waitlist_lookup ON waitlist_entries (tenant_id, provider_id, status, priority ASC, created_at ASC);

-- 10. Encounters
CREATE TABLE encounters (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  appointment_id  UUID UNIQUE REFERENCES appointments(id) ON DELETE SET NULL,
  patient_id      UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  provider_id     UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  department_id   UUID NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  status          TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'in_progress', 'completed', 'cancelled')),
  chief_complaint TEXT NOT NULL,
  vitals          JSONB NOT NULL DEFAULT '{}'::jsonb,
  clinical_notes  TEXT,
  started_at      TIMESTAMPTZ,
  ended_at        TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_encounters_patient ON encounters (tenant_id, patient_id, created_at DESC);

-- 11. Diagnoses
CREATE TABLE diagnoses (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  encounter_id    UUID NOT NULL REFERENCES encounters(id) ON DELETE RESTRICT,
  patient_id      UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  icd10_code      TEXT NOT NULL,
  description     TEXT NOT NULL,
  severity        TEXT NOT NULL CHECK (severity IN ('mild', 'moderate', 'severe', 'critical')),
  recorded_by     UUID NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_diagnoses_patient ON diagnoses (tenant_id, patient_id);

-- 12. Prescriptions
CREATE TABLE prescriptions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  encounter_id    UUID NOT NULL REFERENCES encounters(id) ON DELETE RESTRICT,
  patient_id      UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  prescriber_id   UUID NOT NULL REFERENCES users(id),
  medication_name TEXT NOT NULL,
  dosage          TEXT NOT NULL,
  frequency       TEXT NOT NULL,
  duration_days   INTEGER NOT NULL CHECK (duration_days BETWEEN 1 AND 365),
  quantity        INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 1000),
  instructions    TEXT,
  status          TEXT NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered', 'verified', 'dispensed', 'cancelled')),
  safety_warning  TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_prescriptions_patient ON prescriptions (tenant_id, patient_id, created_at DESC);

-- 13. Lab Orders & Results
CREATE TABLE lab_orders (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  encounter_id    UUID NOT NULL REFERENCES encounters(id) ON DELETE RESTRICT,
  patient_id      UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  ordered_by      UUID NOT NULL REFERENCES users(id),
  test_code       TEXT NOT NULL,
  test_name       TEXT NOT NULL,
  priority        TEXT NOT NULL DEFAULT 'routine' CHECK (priority IN ('routine', 'urgent', 'stat')),
  status          TEXT NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered', 'collected', 'processing', 'completed', 'cancelled')),
  ordered_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at    TIMESTAMPTZ
);
CREATE INDEX idx_lab_orders_status ON lab_orders (tenant_id, status, ordered_at DESC);

CREATE TABLE lab_results (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  lab_order_id    UUID NOT NULL UNIQUE REFERENCES lab_orders(id) ON DELETE RESTRICT,
  patient_id      UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  numeric_value   NUMERIC(12, 4),
  text_value      TEXT,
  unit            TEXT NOT NULL,
  ref_low         NUMERIC(12, 4),
  ref_high        NUMERIC(12, 4),
  abnormal_flag   TEXT NOT NULL DEFAULT 'normal' CHECK (abnormal_flag IN ('normal', 'low', 'high', 'critical')),
  verified_by     UUID NOT NULL REFERENCES users(id),
  verified_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (numeric_value IS NOT NULL OR (text_value IS NOT NULL AND length(trim(text_value)) > 0))
);
CREATE INDEX idx_lab_results_patient ON lab_results (tenant_id, patient_id, verified_at DESC);

-- 14. Billing (Invoices & Payments)
CREATE TABLE invoices (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  patient_id      UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  encounter_id    UUID REFERENCES encounters(id) ON DELETE SET NULL,
  invoice_number  TEXT NOT NULL,
  line_items      JSONB NOT NULL DEFAULT '[]'::jsonb,
  subtotal_cents  INTEGER NOT NULL CHECK (subtotal_cents >= 0),
  tax_cents       INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
  total_cents     INTEGER NOT NULL CHECK (total_cents >= 0),
  currency        TEXT NOT NULL DEFAULT 'USD',
  status          TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('draft', 'issued', 'paid', 'partially_paid', 'void')),
  due_date        DATE NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, invoice_number)
);

CREATE TABLE payments (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  invoice_id      UUID NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  amount_cents    INTEGER NOT NULL CHECK (amount_cents > 0),
  method          TEXT NOT NULL CHECK (method IN ('card_sandbox', 'insurance_sandbox', 'cash', 'bank_transfer_sandbox')),
  reference       TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  recorded_by     UUID NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, idempotency_key)
);

-- 15. Patient Consents (scope-granular, immediately enforced!)
CREATE TABLE consents (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  patient_id      UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  scope           TEXT NOT NULL CHECK (scope IN ('clinical_records', 'ai_assistance', 'fhir_exchange', 'notifications')),
  granted         BOOLEAN NOT NULL,
  updated_by      UUID NOT NULL REFERENCES users(id),
  reason          TEXT,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, patient_id, scope)
);

-- 16. Append-Only Audit Logs
CREATE TABLE audit_logs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  correlation_id  TEXT NOT NULL,
  actor_id        UUID,
  actor_role      TEXT,
  action          TEXT NOT NULL,
  resource_type   TEXT NOT NULL,
  resource_id     TEXT,
  outcome         TEXT NOT NULL CHECK (outcome IN ('allowed', 'denied', 'error')),
  ip_address      TEXT,
  metadata        JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_audit_tenant_time ON audit_logs (tenant_id, created_at DESC);
CREATE INDEX idx_audit_resource ON audit_logs (tenant_id, resource_type, resource_id);

CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Audit logs are append-only and cannot be modified or deleted.';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_logs_immutable
BEFORE UPDATE OR DELETE ON audit_logs
FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation();

-- 17. Notifications Outbox (retry-safe, idempotent)
CREATE TABLE notifications_outbox (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  patient_id      UUID REFERENCES patients(id) ON DELETE SET NULL,
  channel         TEXT NOT NULL CHECK (channel IN ('email', 'sms')),
  recipient       TEXT NOT NULL,
  subject         TEXT,
  body            TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'dead_letter')),
  attempts        INTEGER NOT NULL DEFAULT 0,
  last_error      TEXT,
  idempotency_key TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at         TIMESTAMPTZ,
  UNIQUE (tenant_id, idempotency_key)
);

-- 18. FHIR R4 Interoperability Mappings
CREATE TABLE fhir_mappings (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  resource_type   TEXT NOT NULL CHECK (resource_type IN ('Patient', 'Appointment', 'Encounter', 'Observation')),
  local_id        TEXT NOT NULL,
  fhir_id         TEXT NOT NULL,
  version_id      TEXT NOT NULL DEFAULT '1',
  last_synced_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sync_status     TEXT NOT NULL CHECK (sync_status IN ('synced', 'pending', 'failed')),
  UNIQUE (tenant_id, resource_type, local_id)
);

-- 19. Idempotency Keys
CREATE TABLE idempotency_keys (
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  key             TEXT NOT NULL,
  method          TEXT NOT NULL,
  path            TEXT NOT NULL,
  response_status INTEGER NOT NULL,
  response_body   JSONB NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at      TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (tenant_id, key)
);
