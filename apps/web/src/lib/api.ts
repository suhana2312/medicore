export type Role =
  | 'patient'
  | 'receptionist'
  | 'doctor'
  | 'nurse'
  | 'lab_tech'
  | 'billing'
  | 'admin';

export interface AuthUser {
  id: string;
  tenantId: string;
  email: string;
  fullName: string;
  role: Role;
  departmentId?: string;
  patientId?: string;
}

export interface ApiErrorPayload {
  error?: {
    code?: string;
    message?: string;
    correlationId?: string;
  };
}

export const API_BASE =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, '') ?? '/api/v1';

export const DEMO_ACCOUNTS: Array<{ role: Role; label: string; email: string; desc: string }> = [
  { role: 'admin', label: 'Hospital Admin', email: 'admin@medicore.demo', desc: 'Audit logs, AI flags, incidents, FHIR' },
  { role: 'doctor', label: 'Doctor (Dr. Patel)', email: 'dr.patel@medicore.demo', desc: 'Assigned patients, encounters, Rx' },
  { role: 'nurse', label: 'Nurse (Maya Lin)', email: 'nurse.maya@medicore.demo', desc: 'Department care queue & vitals' },
  { role: 'receptionist', label: 'Receptionist', email: 'reception@medicore.demo', desc: 'Registration, booking & waitlist' },
  { role: 'lab_tech', label: 'Lab Technician', email: 'lab@medicore.demo', desc: 'Lab orders & verified results' },
  { role: 'billing', label: 'Billing Officer', email: 'billing@medicore.demo', desc: 'Invoices & idempotent payments' },
  { role: 'patient', label: 'Patient (Alice)', email: 'patient.alice@medicore.demo', desc: 'Own records, consents & portal' },
];

export class ApiClientError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public correlationId?: string
  ) {
    super(message);
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { token?: string | null } = {}
): Promise<T> {
  const { token, headers, ...rest } = options;
  const res = await fetch(`${API_BASE}${path}`, {
    ...rest,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(headers ?? {}),
    },
  });

  const text = await res.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      throw new ApiClientError(
        res.status,
        'NON_JSON_RESPONSE',
        `Server returned an unexpected non-JSON response (${res.status}). Check that the API endpoint is reachable.`
      );
    }
  }
  if (!res.ok) {
    const err = data as ApiErrorPayload;
    throw new ApiClientError(
      res.status,
      err.error?.code ?? 'API_ERROR',
      err.error?.message ?? `Request failed (${res.status})`,
      err.error?.correlationId
    );
  }
  return data as T;
}

export function formatCents(cents: number, currency = 'USD'): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
}

export function badgeClass(status: string): string {
  const s = status.toLowerCase();
  if (['paid', 'completed', 'verified', 'normal', 'sent', 'ok', 'approved', 'synced', 'active'].includes(s)) {
    return 'bg-emerald-50 text-emerald-700 ring-emerald-200';
  }
  if (['cancelled', 'critical', 'denied', 'failed', 'dead_letter', 'rejected', 'revoked', 'error', 'no_show'].includes(s)) {
    return 'bg-rose-50 text-rose-700 ring-rose-200';
  }
  if (['urgent', 'stat', 'high', 'low', 'awaiting_approval', 'pending', 'offered', 'partially_paid'].includes(s)) {
    return 'bg-amber-50 text-amber-800 ring-amber-200';
  }
  return 'bg-sky-50 text-sky-700 ring-sky-200';
}
