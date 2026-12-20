export type Role =
  | 'patient'
  | 'receptionist'
  | 'doctor'
  | 'nurse'
  | 'lab_tech'
  | 'billing'
  | 'admin';

export const ALL_ROLES: Role[] = [
  'patient',
  'receptionist',
  'doctor',
  'nurse',
  'lab_tech',
  'billing',
  'admin',
];

export type AppointmentStatus =
  | 'scheduled'
  | 'checked_in'
  | 'in_progress'
  | 'completed'
  | 'cancelled'
  | 'no_show';

export type EncounterStatus = 'planned' | 'in_progress' | 'completed' | 'cancelled';
export type PrescriptionStatus = 'ordered' | 'verified' | 'dispensed' | 'cancelled';
export type LabOrderStatus = 'ordered' | 'collected' | 'processing' | 'completed' | 'cancelled';
export type InvoiceStatus = 'draft' | 'issued' | 'paid' | 'partially_paid' | 'void';
export type ConsentScope = 'clinical_records' | 'ai_assistance' | 'fhir_exchange' | 'notifications';

export interface AuthUser {
  id: string;
  tenantId: string;
  email: string;
  fullName: string;
  role: Role;
  departmentId?: string;
  patientId?: string;
}

export interface Tenant {
  id: string;
  name: string;
  slug: string;
  timezone: string;
}

export interface Department {
  id: string;
  tenantId: string;
  code: string;
  name: string;
  description: string;
  isActive: boolean;
}

export interface UserRecord {
  id: string;
  tenantId: string;
  email: string;
  passwordHash: string;
  fullName: string;
  role: Role;
  isActive: boolean;
  failedLogins: number;
  lockedUntil?: string;
  createdAt: string;
}

export interface RefreshTokenRecord {
  id: string;
  tenantId: string;
  userId: string;
  familyId: string;
  tokenHash: string;
  expiresAt: string;
  revokedAt?: string;
  replacedById?: string;
}

export interface StaffProfile {
  id: string;
  tenantId: string;
  userId: string;
  departmentId: string;
  specialty: string;
  licenseNumber: string;
  timezone: string;
}

export interface Patient {
  id: string;
  tenantId: string;
  userId?: string;
  mrn: string;
  fullName: string;
  dateOfBirth: string;
  sex: 'female' | 'male' | 'other' | 'unknown';
  phone?: string;
  email?: string;
  address?: string;
  emergencyContact?: string;
  bloodGroup?: string;
  allergies: string[];
  primaryDoctorId?: string;
  departmentId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderAvailability {
  id: string;
  tenantId: string;
  providerId: string;
  dayOfWeek: number;
  startTimeLocal: string;
  endTimeLocal: string;
  slotMinutes: number;
  timezone: string;
  isActive: boolean;
}

export interface Appointment {
  id: string;
  tenantId: string;
  patientId: string;
  providerId: string;
  departmentId: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  reason: string;
  status: AppointmentStatus;
  cancellationReason?: string;
  idempotencyKey?: string;
  version: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface WaitlistEntry {
  id: string;
  tenantId: string;
  patientId: string;
  providerId: string;
  departmentId: string;
  preferredAfter: string;
  preferredBefore: string;
  priority: number;
  reason: string;
  status: 'waiting' | 'offered' | 'booked' | 'expired' | 'cancelled';
  offeredSlotAt?: string;
  createdAt: string;
}

export interface Encounter {
  id: string;
  tenantId: string;
  appointmentId?: string;
  patientId: string;
  providerId: string;
  departmentId: string;
  status: EncounterStatus;
  chiefComplaint: string;
  vitals: Record<string, string | number>;
  clinicalNotes?: string;
  startedAt?: string;
  endedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Diagnosis {
  id: string;
  tenantId: string;
  encounterId: string;
  patientId: string;
  icd10Code: string;
  description: string;
  severity: 'mild' | 'moderate' | 'severe' | 'critical';
  recordedBy: string;
  createdAt: string;
}

export interface Prescription {
  id: string;
  tenantId: string;
  encounterId: string;
  patientId: string;
  prescriberId: string;
  medicationName: string;
  dosage: string;
  frequency: string;
  durationDays: number;
  quantity: number;
  instructions?: string;
  status: PrescriptionStatus;
  safetyWarning?: string;
  createdAt: string;
  updatedAt: string;
}

export interface LabOrder {
  id: string;
  tenantId: string;
  encounterId: string;
  patientId: string;
  orderedBy: string;
  testCode: string;
  testName: string;
  priority: 'routine' | 'urgent' | 'stat';
  status: LabOrderStatus;
  orderedAt: string;
  completedAt?: string;
}

export interface LabResult {
  id: string;
  tenantId: string;
  labOrderId: string;
  patientId: string;
  numericValue?: number;
  textValue?: string;
  unit: string;
  refLow?: number;
  refHigh?: number;
  abnormalFlag: 'normal' | 'low' | 'high' | 'critical';
  verifiedBy: string;
  verifiedAt: string;
}

export interface InvoiceLineItem {
  description: string;
  code: string;
  quantity: number;
  unitCents: number;
}

export interface Invoice {
  id: string;
  tenantId: string;
  patientId: string;
  encounterId?: string;
  invoiceNumber: string;
  lineItems: InvoiceLineItem[];
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  currency: string;
  status: InvoiceStatus;
  dueDate: string;
  createdAt: string;
  updatedAt: string;
}

export interface Payment {
  id: string;
  tenantId: string;
  invoiceId: string;
  amountCents: number;
  method: 'card_sandbox' | 'insurance_sandbox' | 'cash' | 'bank_transfer_sandbox';
  reference: string;
  idempotencyKey: string;
  recordedBy: string;
  createdAt: string;
}

export interface ConsentRecord {
  id: string;
  tenantId: string;
  patientId: string;
  scope: ConsentScope;
  granted: boolean;
  updatedBy: string;
  reason?: string;
  updatedAt: string;
}

export interface AuditLog {
  id: string;
  tenantId: string;
  correlationId: string;
  actorId?: string;
  actorRole?: string;
  action: string;
  resourceType: string;
  resourceId?: string;
  outcome: 'allowed' | 'denied' | 'error';
  ipAddress?: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface NotificationOutboxItem {
  id: string;
  tenantId: string;
  patientId?: string;
  channel: 'email' | 'sms';
  recipient: string;
  subject?: string;
  body: string;
  status: 'pending' | 'sent' | 'failed' | 'dead_letter';
  attempts: number;
  lastError?: string;
  idempotencyKey: string;
  createdAt: string;
  sentAt?: string;
}

export interface FhirMapping {
  id: string;
  tenantId: string;
  resourceType: 'Patient' | 'Appointment' | 'Encounter' | 'Observation';
  localId: string;
  fhirId: string;
  versionId: string;
  lastSyncedAt: string;
  syncStatus: 'synced' | 'pending' | 'failed';
}

export interface AiDocument {
  id: string;
  tenantId: string;
  sourceType: 'policy' | 'sop' | 'patient_summary' | 'lab_reference' | 'faq';
  sourceId: string;
  title: string;
  patientId?: string;
  allowedRoles: Role[];
  consentScope?: 'ai_assistance' | 'clinical_records';
  retentionUntil?: string;
  contentHash: string;
  version: number;
  status: 'active' | 'revoked' | 'deleted';
  updatedAt: string;
}

export interface AiDocumentChunk {
  id: string;
  tenantId: string;
  documentId: string;
  chunkIndex: number;
  content: string;
  metadata: Record<string, unknown>;
  embedding: number[];
  embeddingVersion: string;
  accessScope: string;
  revokedAt?: string;
}

export interface AiRequestLog {
  id: string;
  correlationId: string;
  tenantId: string;
  userId: string;
  userRole: Role;
  promptId: string;
  promptVersion: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
  status: 'ok' | 'degraded' | 'blocked' | 'error';
  fallbackUsed: boolean;
  citationCount: number;
  errorCode?: string;
  createdAt: string;
}

export interface AiFeedback {
  id: string;
  tenantId: string;
  requestId: string;
  userId: string;
  rating: 'up' | 'down';
  correctionNote?: string;
  createdAt: string;
}

export interface AgentRun {
  id: string;
  tenantId: string;
  userId: string;
  userRole: Role;
  correlationId: string;
  currentState:
    | 'classify_intent'
    | 'authorize_and_retrieve'
    | 'plan_tool_calls'
    | 'policy_gate'
    | 'await_human_approval'
    | 'execute_tools'
    | 'synthesize_response'
    | 'completed'
    | 'escalated'
    | 'failed';
  iterationCount: number;
  maxIterations: number;
  status: 'running' | 'awaiting_approval' | 'completed' | 'escalated' | 'failed' | 'cancelled';
  checkpoint: Record<string, unknown>;
  escalatedReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentApproval {
  id: string;
  tenantId: string;
  runId: string;
  toolName: string;
  sanitizedArgs: Record<string, unknown>;
  proposedSummary: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  requestedBy: string;
  decidedBy?: string;
  decisionNote?: string;
  idempotencyKey: string;
  createdAt: string;
  decidedAt?: string;
}

export interface McpToolAudit {
  id: string;
  tenantId: string;
  correlationId: string;
  actorId: string;
  actorRole: Role;
  toolName: string;
  accessMode: 'read' | 'write';
  status: 'ok' | 'denied' | 'error' | 'approval_required';
  durationMs: number;
  errorCode?: string;
  createdAt: string;
}
