import { AppError, uuid } from '../lib.js';
import type { MemoryHospitalStore } from '../store/memoryStore.js';
import type {
  AppointmentStatus,
  EncounterStatus,
  InvoiceStatus,
  LabOrderStatus,
  PrescriptionStatus,
} from '../types.js';

// Explicit state transition matrices (Assessment 07)
const APPOINTMENT_TRANSITIONS: Record<AppointmentStatus, AppointmentStatus[]> = {
  scheduled: ['checked_in', 'cancelled', 'no_show'],
  checked_in: ['in_progress', 'cancelled', 'no_show'],
  in_progress: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
  no_show: [],
};

const ENCOUNTER_TRANSITIONS: Record<EncounterStatus, EncounterStatus[]> = {
  planned: ['in_progress', 'cancelled'],
  in_progress: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
};

const PRESCRIPTION_TRANSITIONS: Record<PrescriptionStatus, PrescriptionStatus[]> = {
  ordered: ['verified', 'cancelled'],
  verified: ['dispensed', 'cancelled'],
  dispensed: [],
  cancelled: [],
};

const LAB_ORDER_TRANSITIONS: Record<LabOrderStatus, LabOrderStatus[]> = {
  ordered: ['collected', 'cancelled'],
  collected: ['processing', 'cancelled'],
  processing: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
};

const INVOICE_TRANSITIONS: Record<InvoiceStatus, InvoiceStatus[]> = {
  draft: ['issued', 'void'],
  issued: ['partially_paid', 'paid', 'void'],
  partially_paid: ['paid', 'void'],
  paid: [],
  void: [],
};

export function assertAppointmentTransition(from: AppointmentStatus, to: AppointmentStatus): void {
  if (!APPOINTMENT_TRANSITIONS[from].includes(to)) {
    throw new AppError(409, 'INVALID_STATE_TRANSITION', `Cannot transition appointment from '${from}' to '${to}'.`);
  }
}

export function assertEncounterTransition(from: EncounterStatus, to: EncounterStatus): void {
  if (!ENCOUNTER_TRANSITIONS[from].includes(to)) {
    throw new AppError(409, 'INVALID_STATE_TRANSITION', `Cannot transition encounter from '${from}' to '${to}'.`);
  }
}

export function assertPrescriptionTransition(from: PrescriptionStatus, to: PrescriptionStatus): void {
  if (!PRESCRIPTION_TRANSITIONS[from].includes(to)) {
    throw new AppError(409, 'INVALID_STATE_TRANSITION', `Cannot transition prescription from '${from}' to '${to}'.`);
  }
}

export function assertLabOrderTransition(from: LabOrderStatus, to: LabOrderStatus): void {
  if (!LAB_ORDER_TRANSITIONS[from].includes(to)) {
    throw new AppError(409, 'INVALID_STATE_TRANSITION', `Cannot transition lab order from '${from}' to '${to}'.`);
  }
}

export function assertInvoiceTransition(from: InvoiceStatus, to: InvoiceStatus): void {
  if (!INVOICE_TRANSITIONS[from].includes(to)) {
    throw new AppError(409, 'INVALID_STATE_TRANSITION', `Cannot transition invoice from '${from}' to '${to}'.`);
  }
}

// Medication safety cross-check against patient allergies (synthetic rule engine)
const ALLERGY_CONFLICTS: Array<{ allergyKeyword: string; medKeyword: string; warning: string }> = [
  { allergyKeyword: 'penicillin', medKeyword: 'amoxicillin', warning: 'Allergy alert: patient has documented Penicillin allergy (cross-reactive with Amoxicillin).' },
  { allergyKeyword: 'penicillin', medKeyword: 'penicillin', warning: 'Allergy alert: patient has documented Penicillin allergy.' },
  { allergyKeyword: 'sulfa', medKeyword: 'sulfamethoxazole', warning: 'Allergy alert: patient has documented Sulfa allergy.' },
];

export function checkPrescriptionSafety(allergies: string[], medicationName: string): string | undefined {
  const medLower = medicationName.toLowerCase();
  for (const allergy of allergies) {
    const aLower = allergy.toLowerCase();
    for (const rule of ALLERGY_CONFLICTS) {
      if (aLower.includes(rule.allergyKeyword) && medLower.includes(rule.medKeyword)) {
        return rule.warning;
      }
    }
  }
  return undefined;
}

// Reference range evaluation for lab results (metadata flag only, NOT a diagnosis!)
export function evaluateLabFlag(
  value: number | undefined,
  refLow: number | undefined,
  refHigh: number | undefined
): 'normal' | 'low' | 'high' | 'critical' {
  if (value === undefined || Number.isNaN(value)) return 'normal';
  if (refLow !== undefined && value < refLow * 0.8) return 'critical';
  if (refHigh !== undefined && value > refHigh * 1.2) return 'critical';
  if (refLow !== undefined && value < refLow) return 'low';
  if (refHigh !== undefined && value > refHigh) return 'high';
  return 'normal';
}

// Promote highest-priority waiting list entry when an appointment is cancelled
export function promoteWaitlistForCancelledSlot(
  store: MemoryHospitalStore,
  tenantId: string,
  providerId: string,
  freedStartsAt: string
) {
  const slotMs = new Date(freedStartsAt).getTime();
  const candidates = store.waitlist
    .filter(
      (w) =>
        w.tenantId === tenantId &&
        w.providerId === providerId &&
        w.status === 'waiting' &&
        new Date(w.preferredAfter).getTime() <= slotMs &&
        new Date(w.preferredBefore).getTime() >= slotMs
    )
    .sort((a, b) => a.priority - b.priority || a.createdAt.localeCompare(b.createdAt));

  if (candidates.length === 0) return null;
  const chosen = candidates[0];
  chosen.status = 'offered';
  chosen.offeredSlotAt = freedStartsAt;

  const patient = store.patients.find((p) => p.id === chosen.patientId);
  if (patient && store.hasConsent(tenantId, patient.id, 'notifications')) {
    enqueueNotification(store, {
      tenantId,
      patientId: patient.id,
      channel: patient.email ? 'email' : 'sms',
      recipient: patient.email ?? patient.phone ?? 'sandbox@medicore.demo',
      subject: 'Waitlist Slot Available',
      body: `A slot opened at ${freedStartsAt}. Please confirm booking in your MediCore portal.`,
      idempotencyKey: `waitlist-offer-${chosen.id}-${freedStartsAt}`,
    });
  }
  return chosen;
}

// Retry-safe idempotent notification outbox (BullMQ/Redis-compatible adapter)
export function enqueueNotification(
  store: MemoryHospitalStore,
  input: {
    tenantId: string;
    patientId?: string;
    channel: 'email' | 'sms';
    recipient: string;
    subject?: string;
    body: string;
    idempotencyKey: string;
  }
) {
  const existing = store.notifications.find(
    (n) => n.tenantId === input.tenantId && n.idempotencyKey === input.idempotencyKey
  );
  if (existing) return existing;

  const item = {
    id: uuid(),
    ...input,
    status: 'pending' as const,
    attempts: 0,
    createdAt: new Date().toISOString(),
  };
  store.notifications.push(item);
  return item;
}

export function processNotificationOutbox(store: MemoryHospitalStore, maxAttempts = 3) {
  let processed = 0;
  let deadLettered = 0;
  for (const item of store.notifications) {
    if (item.status !== 'pending' && item.status !== 'failed') continue;
    item.attempts += 1;
    // Simulate sandbox delivery failure if recipient contains "fail.sandbox"
    if (item.recipient.includes('fail.sandbox')) {
      item.lastError = 'SANDBOX_SMTP_TIMEOUT';
      if (item.attempts >= maxAttempts) {
        item.status = 'dead_letter';
        deadLettered += 1;
      } else {
        item.status = 'failed';
      }
      continue;
    }
    item.status = 'sent';
    item.lastError = undefined;
    item.sentAt = new Date().toISOString();
    processed += 1;
  }
  return { processed, deadLettered };
}
