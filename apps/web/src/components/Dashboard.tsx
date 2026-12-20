'use client';

import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  Bot,
  Building2,
  Calendar,
  CreditCard,
  FileText,
  FlaskConical,
  LogOut,
  Plus,
  Search,
  Shield,
  Stethoscope,
  Users,
} from 'lucide-react';
import { type AuthUser, apiFetch, badgeClass, formatCents } from '@/lib/api';
import { AdminPanel } from './AdminPanel';
import { AiAssistantDrawer } from './AiAssistantDrawer';
import { AnalyticsCharts } from './AnalyticsCharts';
import { Modal } from './Modal';

type TabKey =
  | 'overview'
  | 'patients'
  | 'appointments'
  | 'clinical'
  | 'labs'
  | 'billing'
  | 'staff'
  | 'admin';

interface DashboardProps {
  token: string;
  refreshToken: string;
  user: AuthUser;
  onLogout: () => void;
}

export function Dashboard({ token, refreshToken, user, onLogout }: DashboardProps) {
  const qc = useQueryClient();
  const [activeTab, setActiveTab] = useState<TabKey>('overview');
  const [aiOpen, setAiOpen] = useState(false);
  const [toast, setToast] = useState<{ kind: 'ok' | 'error'; msg: string } | null>(null);

  // Patient search & pagination
  const [patSearch, setPatSearch] = useState('');
  const [patPage, setPatPage] = useState(1);

  // Modals
  const [bookModalOpen, setBookModalOpen] = useState(false);
  const [waitlistModalOpen, setWaitlistModalOpen] = useState(false);
  const [patientModalOpen, setPatientModalOpen] = useState(false);
  const [encModalOpen, setEncModalOpen] = useState(false);
  const [vitalsModalEnc, setVitalsModalEnc] = useState<any | null>(null);
  const [diagModalEnc, setDiagModalEnc] = useState<any | null>(null);
  const [rxModalOpen, setRxModalOpen] = useState(false);
  const [labOrderModalOpen, setLabOrderModalOpen] = useState(false);
  const [labModalOrder, setLabModalOrder] = useState<any | null>(null);
  const [invoiceModalOpen, setInvoiceModalOpen] = useState(false);
  const [deptModalOpen, setDeptModalOpen] = useState(false);
  const [staffModalOpen, setStaffModalOpen] = useState(false);
  const [fhirJson, setFhirJson] = useState<string | null>(null);

  // Slot lookup state
  const [slotDoctorId, setSlotDoctorId] = useState('');
  const [slotDate, setSlotDate] = useState('2027-01-19');
  const [slotResults, setSlotResults] = useState<Array<{ startsAt: string; timezone: string; available: boolean }>>([]);

  // Forms state
  const [bookPatientId, setBookPatientId] = useState('');
  const [bookProviderId, setBookProviderId] = useState('');
  const [bookDate, setBookDate] = useState('2027-03-10T10:00');
  const [bookReason, setBookReason] = useState('Follow-up consultation');

  const [patName, setPatName] = useState('');
  const [patDob, setPatDob] = useState('1990-05-15');
  const [patSex, setPatSex] = useState<'female' | 'male' | 'other'>('female');
  const [patEmail, setPatEmail] = useState('');
  const [patAllergies, setPatAllergies] = useState('');

  const [encPatientId, setEncPatientId] = useState('');
  const [encComplaint, setEncComplaint] = useState('');
  const [vitalBp, setVitalBp] = useState('120/80');
  const [vitalHr, setVitalHr] = useState('72');
  const [vitalNotes, setVitalNotes] = useState('');

  const [diagCode, setDiagCode] = useState('I10');
  const [diagDesc, setDiagDesc] = useState('');
  const [diagSeverity, setDiagSeverity] = useState<'mild' | 'moderate' | 'severe' | 'critical'>('mild');

  const [rxEncId, setRxEncId] = useState('');
  const [rxPatientId, setRxPatientId] = useState('');
  const [rxMed, setRxMed] = useState('');
  const [rxDose, setRxDose] = useState('10 mg');
  const [rxFreq, setRxFreq] = useState('Once daily');
  const [rxOverride, setRxOverride] = useState(false);

  const [loEncId, setLoEncId] = useState('');
  const [loPatientId, setLoPatientId] = useState('');
  const [loCode, setLoCode] = useState('HBA1C');
  const [loName, setLoName] = useState('Hemoglobin A1c');
  const [loPriority, setLoPriority] = useState<'routine' | 'urgent' | 'stat'>('routine');

  const [labPatientId, setLabPatientId] = useState('');
  const [labVal, setLabVal] = useState('4.5');
  const [labUnit, setLabUnit] = useState('mg/dL');
  const [labLow, setLabLow] = useState('0');
  const [labHigh, setLabHigh] = useState('130');

  const [invPatientId, setInvPatientId] = useState('');
  const [invDesc, setInvDesc] = useState('Outpatient Consultation');
  const [invCode, setInvCode] = useState('CPT-99213');
  const [invCents, setInvCents] = useState('12000');

  const [deptCode, setDeptCode] = useState('');
  const [deptName, setDeptName] = useState('');
  const [staffName, setStaffName] = useState('');
  const [staffEmail, setStaffEmail] = useState('');
  const [staffRole, setStaffRole] = useState<'doctor' | 'nurse' | 'receptionist' | 'lab_tech' | 'billing'>('nurse');
  const [staffDeptId, setStaffDeptId] = useState('');
  const [staffSpec, setStaffSpec] = useState('');

  const notify = (kind: 'ok' | 'error', msg: string) => {
    setToast({ kind, msg });
    setTimeout(() => setToast(null), 5500);
  };

  const tabs = useMemo(() => {
    const all: Array<{ key: TabKey; label: string; icon: React.ComponentType<{ className?: string }>; roles: AuthUser['role'][] }> = [
      { key: 'overview', label: 'Overview', icon: Activity, roles: ['admin', 'doctor', 'nurse', 'receptionist', 'lab_tech', 'billing', 'patient'] },
      { key: 'patients', label: 'Patients & Consent', icon: Users, roles: ['admin', 'doctor', 'nurse', 'receptionist', 'patient', 'lab_tech', 'billing'] },
      { key: 'appointments', label: 'Appointments & Waitlist', icon: Calendar, roles: ['admin', 'doctor', 'nurse', 'receptionist', 'patient'] },
      { key: 'clinical', label: 'Encounters & Rx', icon: Stethoscope, roles: ['admin', 'doctor', 'nurse', 'patient'] },
      { key: 'labs', label: 'Lab Orders & Results', icon: FlaskConical, roles: ['admin', 'doctor', 'nurse', 'lab_tech', 'patient'] },
      { key: 'billing', label: 'Billing & Invoices', icon: CreditCard, roles: ['admin', 'billing', 'patient'] },
      { key: 'staff', label: 'Staff & Departments', icon: Building2, roles: ['admin', 'receptionist', 'doctor'] },
      { key: 'admin', label: 'Governance & Comms', icon: Shield, roles: ['admin'] },
    ];
    return all.filter((t) => t.roles.includes(user.role));
  }, [user.role]);

  // Queries
  const patientsQ = useQuery({
    queryKey: ['patients', user.id, patSearch, patPage],
    queryFn: () =>
      apiFetch<{ data: Array<any>; pagination: { page: number; limit: number; total: number } }>(
        `/patients?q=${encodeURIComponent(patSearch)}&page=${patPage}&limit=10`,
        { token }
      ),
  });
  const deptsQ = useQuery({
    queryKey: ['departments', user.id],
    queryFn: () => apiFetch<{ data: Array<any> }>('/departments', { token }),
  });
  const staffQ = useQuery({
    queryKey: ['staff', user.id],
    queryFn: () => apiFetch<{ data: Array<any> }>('/staff', { token }),
  });
  const apptsQ = useQuery({
    queryKey: ['appointments', user.id],
    queryFn: () => apiFetch<{ data: Array<any> }>('/appointments', { token }),
    enabled: ['admin', 'doctor', 'nurse', 'receptionist', 'patient', 'billing'].includes(user.role),
  });
  const waitlistQ = useQuery({
    queryKey: ['waitlist', user.id],
    queryFn: () => apiFetch<{ data: Array<any> }>('/waitlist', { token }),
    enabled: ['admin', 'receptionist', 'doctor', 'nurse'].includes(user.role),
  });
  const encountersQ = useQuery({
    queryKey: ['encounters', user.id],
    queryFn: () => apiFetch<{ data: Array<any> }>('/encounters', { token }),
    enabled: ['admin', 'doctor', 'nurse', 'patient'].includes(user.role),
  });
  const rxQ = useQuery({
    queryKey: ['prescriptions', user.id],
    queryFn: () => apiFetch<{ data: Array<any> }>('/prescriptions', { token }),
    enabled: ['admin', 'doctor', 'nurse', 'patient'].includes(user.role),
  });
  const labsQ = useQuery({
    queryKey: ['labs', user.id],
    queryFn: () => apiFetch<{ data: Array<any> }>('/lab/orders', { token }),
    enabled: ['admin', 'doctor', 'nurse', 'lab_tech', 'patient'].includes(user.role),
  });
  const invoicesQ = useQuery({
    queryKey: ['invoices', user.id],
    queryFn: () => apiFetch<{ data: Array<any> }>('/billing/invoices', { token }),
    enabled: ['admin', 'billing', 'patient'].includes(user.role),
  });
  const analyticsQ = useQuery({
    queryKey: ['analytics', user.id],
    queryFn: () => apiFetch<{ source: string; data: any }>('/analytics/summary', { token }),
    enabled: ['admin', 'doctor', 'billing'].includes(user.role),
  });
  const utilQ = useQuery({
    queryKey: ['analytics-util', user.id],
    queryFn: () => apiFetch<{ source: string; data: { data: Array<any> } }>('/analytics/utilization', { token }),
    enabled: ['admin', 'doctor', 'billing'].includes(user.role),
  });
  const tatQ = useQuery({
    queryKey: ['analytics-tat', user.id],
    queryFn: () => apiFetch<{ source: string; data: { data: Array<any> } }>('/analytics/turnaround', { token }),
    enabled: ['admin', 'doctor', 'lab_tech'].includes(user.role),
  });
  const popQ = useQuery({
    queryKey: ['analytics-pop', user.id],
    queryFn: () => apiFetch<{ source: string; data: any }>('/analytics/population', { token }),
    enabled: ['admin', 'doctor'].includes(user.role),
  });
  const approvalsQ = useQuery({
    queryKey: ['approvals', user.id],
    queryFn: () => apiFetch<{ data: Array<any> }>('/agent/approvals', { token }),
    enabled: ['admin', 'doctor', 'receptionist'].includes(user.role),
  });
  const patientConsentsQ = useQuery({
    queryKey: ['consents', user.patientId],
    queryFn: () => apiFetch<{ data: Array<any> }>(`/consents/${user.patientId}`, { token }),
    enabled: user.role === 'patient' && Boolean(user.patientId),
  });

  const patients = patientsQ.data?.data ?? [];
  const depts = deptsQ.data?.data ?? [];
  const staff = staffQ.data?.data ?? [];
  const doctors = staff.filter((s) => s.role === 'doctor');
  const appointments = apptsQ.data?.data ?? [];
  const waitlist = waitlistQ.data?.data ?? [];
  const encounters = encountersQ.data?.data ?? [];
  const prescriptions = rxQ.data?.data ?? [];
  const labs = labsQ.data?.data ?? [];
  const invoices = invoicesQ.data?.data ?? [];

  async function handleLogout() {
    await apiFetch('/auth/logout', { method: 'POST', token, body: JSON.stringify({ refreshToken }) }).catch(() => {});
    onLogout();
  }

  async function handleLookupSlots() {
    const docId = slotDoctorId || doctors[0]?.id;
    if (!docId) return;
    try {
      const res = await apiFetch<{ data: { slots: Array<any> } }>(`/providers/${docId}/slots?date=${slotDate}`, { token });
      setSlotResults(res.data.slots);
      if (res.data.slots.length === 0) notify('ok', 'No shift schedule configured for that weekday. Try Tuesday (2027-01-19).');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Slot lookup failed.');
    }
  }

  async function handleBookAppointment(e: React.FormEvent) {
    e.preventDefault();
    try {
      const start = new Date(bookDate);
      const end = new Date(start.getTime() + 30 * 60 * 1000);
      await apiFetch('/appointments', {
        method: 'POST',
        token,
        headers: { 'Idempotency-Key': `ui-appt-${Date.now()}` },
        body: JSON.stringify({
          patientId: bookPatientId || user.patientId || patients[0]?.id,
          providerId: bookProviderId || doctors[0]?.id,
          startsAt: start.toISOString(),
          endsAt: end.toISOString(),
          timezone: 'UTC',
          reason: bookReason,
        }),
      });
      notify('ok', 'Appointment booked (conflict-checked & audited).');
      setBookModalOpen(false);
      await qc.invalidateQueries({ queryKey: ['appointments'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Booking failed.');
    }
  }

  async function handleAddWaitlist(e: React.FormEvent) {
    e.preventDefault();
    try {
      const pId = bookPatientId || patients[0]?.id;
      const dId = bookProviderId || doctors[0]?.id;
      const docObj = doctors.find((d) => d.id === dId);
      const after = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      const before = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
      await apiFetch('/waitlist', {
        method: 'POST',
        token,
        body: JSON.stringify({
          patientId: pId,
          providerId: dId,
          departmentId: docObj?.departmentId ?? depts[0]?.id,
          preferredAfter: after,
          preferredBefore: before,
          priority: 2,
          reason: bookReason,
        }),
      });
      notify('ok', 'Patient added to provider waiting list.');
      setWaitlistModalOpen(false);
      await qc.invalidateQueries({ queryKey: ['waitlist'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Waitlist creation failed.');
    }
  }

  async function handleUpdateApptStatus(id: string, status: string) {
    try {
      const res = await apiFetch<{ waitlistPromoted?: { id: string } | null }>(`/appointments/${id}/status`, {
        method: 'PATCH',
        token,
        body: JSON.stringify({ status }),
      });
      notify('ok', res.waitlistPromoted ? `Status → ${status}. Waitlist auto-offered!` : `Status updated to ${status}.`);
      await qc.invalidateQueries({ queryKey: ['appointments'] });
      await qc.invalidateQueries({ queryKey: ['waitlist'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Status update failed.');
    }
  }

  async function handleRegisterPatient(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/patients', {
        method: 'POST',
        token,
        body: JSON.stringify({
          fullName: patName,
          dateOfBirth: patDob,
          sex: patSex,
          email: patEmail || undefined,
          allergies: patAllergies ? patAllergies.split(',').map((s) => s.trim()).filter(Boolean) : [],
          departmentId: doctors[0]?.departmentId,
          primaryDoctorId: doctors[0]?.id,
        }),
      });
      notify('ok', 'Synthetic patient registered with default consent scopes.');
      setPatientModalOpen(false);
      setPatName('');
      setPatEmail('');
      setPatAllergies('');
      await qc.invalidateQueries({ queryKey: ['patients'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Registration failed.');
    }
  }

  async function handleToggleConsent(patientId: string, scope: string, nextGranted: boolean) {
    try {
      await apiFetch(`/consents/${patientId}`, {
        method: 'PUT',
        token,
        body: JSON.stringify({ scope, granted: nextGranted, reason: 'Updated in MediCore portal' }),
      });
      notify('ok', `Consent '${scope}' set to ${nextGranted ? 'granted' : 'revoked'}.`);
      await qc.invalidateQueries({ queryKey: ['consents'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Consent update failed.');
    }
  }

  async function handleCreateEncounter(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/encounters', {
        method: 'POST',
        token,
        body: JSON.stringify({
          patientId: encPatientId || patients[0]?.id,
          chiefComplaint: encComplaint,
          vitals: { bp: vitalBp, heartRate: Number(vitalHr) },
        }),
      });
      notify('ok', 'Encounter created.');
      setEncModalOpen(false);
      setEncComplaint('');
      await qc.invalidateQueries({ queryKey: ['encounters'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Encounter creation failed.');
    }
  }

  async function handleUpdateVitals(e: React.FormEvent) {
    e.preventDefault();
    if (!vitalsModalEnc) return;
    try {
      await apiFetch(`/encounters/${vitalsModalEnc.id}`, {
        method: 'PATCH',
        token,
        body: JSON.stringify({
          vitals: { bp: vitalBp, heartRate: Number(vitalHr) },
          clinicalNotes: vitalNotes || vitalsModalEnc.clinicalNotes,
        }),
      });
      notify('ok', 'Vitals and care notes updated.');
      setVitalsModalEnc(null);
      await qc.invalidateQueries({ queryKey: ['encounters'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Vitals update failed.');
    }
  }

  async function handleAddDiagnosis(e: React.FormEvent) {
    e.preventDefault();
    if (!diagModalEnc) return;
    try {
      await apiFetch(`/encounters/${diagModalEnc.id}/diagnoses`, {
        method: 'POST',
        token,
        body: JSON.stringify({ icd10Code: diagCode, description: diagDesc, severity: diagSeverity }),
      });
      notify('ok', 'ICD-10 diagnosis recorded.');
      setDiagModalEnc(null);
      setDiagDesc('');
      await qc.invalidateQueries({ queryKey: ['encounters'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Diagnosis creation failed.');
    }
  }

  async function handleCreateRx(e: React.FormEvent) {
    e.preventDefault();
    try {
      const encId = rxEncId || encounters[0]?.id;
      const encObj = encounters.find((x) => x.id === encId);
      await apiFetch('/prescriptions', {
        method: 'POST',
        token,
        body: JSON.stringify({
          encounterId: encId,
          patientId: rxPatientId || encObj?.patientId || patients[0]?.id,
          medicationName: rxMed,
          dosage: rxDose,
          frequency: rxFreq,
          durationDays: 14,
          quantity: 14,
          overrideAllergyWarning: rxOverride,
        }),
      });
      notify('ok', 'Prescription ordered.');
      setRxModalOpen(false);
      setRxMed('');
      setRxOverride(false);
      await qc.invalidateQueries({ queryKey: ['prescriptions'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Prescription rejected.');
    }
  }

  async function handleUpdateRxStatus(id: string, status: string) {
    try {
      await apiFetch(`/prescriptions/${id}/status`, { method: 'PATCH', token, body: JSON.stringify({ status }) });
      notify('ok', `Prescription moved to ${status}.`);
      await qc.invalidateQueries({ queryKey: ['prescriptions'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Transition failed.');
    }
  }

  async function handleCreateLabOrder(e: React.FormEvent) {
    e.preventDefault();
    try {
      const encId = loEncId || encounters[0]?.id;
      const encObj = encounters.find((x) => x.id === encId);
      await apiFetch('/lab/orders', {
        method: 'POST',
        token,
        body: JSON.stringify({
          encounterId: encId,
          patientId: loPatientId || encObj?.patientId || patients[0]?.id,
          testCode: loCode,
          testName: loName,
          priority: loPriority,
        }),
      });
      notify('ok', 'Laboratory order created.');
      setLabOrderModalOpen(false);
      await qc.invalidateQueries({ queryKey: ['labs'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Lab order failed.');
    }
  }

  async function handleSubmitLabResult(e: React.FormEvent) {
    e.preventDefault();
    if (!labModalOrder) return;
    try {
      await apiFetch(`/lab/orders/${labModalOrder.id}/results`, {
        method: 'POST',
        token,
        body: JSON.stringify({
          patientId: labPatientId || labModalOrder.patientId,
          numericValue: Number(labVal),
          unit: labUnit,
          refLow: Number(labLow),
          refHigh: Number(labHigh),
        }),
      });
      notify('ok', 'Lab result verified and locked.');
      setLabModalOrder(null);
      await qc.invalidateQueries({ queryKey: ['labs'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Lab submission failed.');
    }
  }

  async function handleAdvanceLabStatus(id: string, status: string) {
    try {
      await apiFetch(`/lab/orders/${id}/status`, { method: 'PATCH', token, body: JSON.stringify({ status }) });
      notify('ok', `Lab order → ${status}.`);
      await qc.invalidateQueries({ queryKey: ['labs'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Transition failed.');
    }
  }

  async function handleCreateInvoice(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/billing/invoices', {
        method: 'POST',
        token,
        body: JSON.stringify({
          patientId: invPatientId || patients[0]?.id,
          lineItems: [{ description: invDesc, code: invCode, quantity: 1, unitCents: Number(invCents) }],
          dueDate: '2027-02-28',
        }),
      });
      notify('ok', 'Invoice issued.');
      setInvoiceModalOpen(false);
      await qc.invalidateQueries({ queryKey: ['invoices'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Invoice creation failed.');
    }
  }

  async function handlePayInvoice(inv: any) {
    try {
      await apiFetch(`/billing/invoices/${inv.id}/payments`, {
        method: 'POST',
        token,
        headers: { 'Idempotency-Key': `ui-pay-${inv.id}` },
        body: JSON.stringify({ amountCents: inv.totalCents, method: 'card_sandbox' }),
      });
      notify('ok', `Sandbox payment recorded for ${inv.invoiceNumber}.`);
      await qc.invalidateQueries({ queryKey: ['invoices'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Payment failed.');
    }
  }

  async function handleCreateDept(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/departments', { method: 'POST', token, body: JSON.stringify({ code: deptCode, name: deptName }) });
      notify('ok', 'Department created.');
      setDeptModalOpen(false);
      setDeptCode('');
      setDeptName('');
      await qc.invalidateQueries({ queryKey: ['departments'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Department creation failed.');
    }
  }

  async function handleCreateStaff(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/staff', {
        method: 'POST',
        token,
        body: JSON.stringify({
          fullName: staffName,
          email: staffEmail,
          role: staffRole,
          departmentId: staffDeptId || depts[0]?.id,
          specialty: staffSpec || 'General Operations',
          licenseNumber: `MC-${Date.now().toString().slice(-4)}`,
        }),
      });
      notify('ok', 'Staff member created.');
      setStaffModalOpen(false);
      setStaffName('');
      setStaffEmail('');
      await qc.invalidateQueries({ queryKey: ['staff'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Staff creation failed.');
    }
  }

  async function handleInspectFhir(patientId: string) {
    try {
      const res = await apiFetch<any>(`/fhir/mock/Patient/${patientId}`, { token });
      setFhirJson(JSON.stringify(res, null, 2));
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'FHIR fetch blocked (check consent).');
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 lg:flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:border-r lg:border-slate-200 lg:bg-white">
        <div className="flex items-center gap-2.5 border-b border-slate-200 px-5 py-4">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-teal-700 text-white">
            <Activity className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <p className="text-sm font-bold text-slate-900">MediCore</p>
            <p className="text-[11px] font-semibold uppercase text-teal-700">{user.role.replace('_', ' ')}</p>
          </div>
        </div>
        <nav aria-label="Sidebar workspace navigation" className="flex-1 space-y-1 p-3">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setActiveTab(tab.key)}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-semibold transition ${
                  active ? 'bg-teal-50 text-teal-800 ring-1 ring-teal-200' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                {tab.label}
              </button>
            );
          })}
        </nav>
        <div className="border-t border-slate-200 p-4 text-xs text-slate-500">
          <p className="font-semibold text-slate-800 truncate">{user.fullName}</p>
          <p className="truncate">{user.email}</p>
          <p className="mt-1 text-[10px]">Tenant: <code>{user.tenantId}</code></p>
        </div>
      </aside>

      <div className="flex-1 min-w-0">
        <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
            <div>
              <p className="text-sm font-bold text-slate-900 lg:hidden">MediCore • {user.role.replace('_', ' ')}</p>
              <p className="hidden text-xs text-slate-500 lg:block">
                Synthetic data environment • Server-enforced RBAC, consent &amp; append-only auditing active
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setAiOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-2 text-xs font-semibold text-white shadow-sm hover:bg-teal-800"
              >
                <Bot className="h-4 w-4" aria-hidden="true" /> AI Assistant
              </button>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" /> Sign out
              </button>
            </div>
          </div>
          {/* Mobile horizontal nav */}
          <nav aria-label="Mobile workspace navigation" className="flex gap-1 overflow-x-auto px-4 pb-2 lg:hidden">
            {tabs.map((tab) => {
              const active = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveTab(tab.key)}
                  className={`shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold ${
                    active ? 'bg-teal-50 text-teal-800 ring-1 ring-teal-200' : 'text-slate-600'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </nav>
        </header>

        <main id="main-content" className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6">
          {toast && (
            <div role="status" aria-live="polite" className={`rounded-xl border px-4 py-3 text-sm font-medium ${toast.kind === 'ok' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-800'}`}>
              {toast.msg}
            </div>
          )}

          {activeTab === 'overview' && (
            <section className="space-y-6">
              <div>
                <h1 className="text-xl font-bold text-slate-900">Welcome, {user.fullName}</h1>
                <p className="text-sm text-slate-600">Role-scoped hospital dashboard powered by Express REST API &amp; FastAPI analytics.</p>
              </div>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <p className="text-xs font-medium text-slate-500">Accessible Patients</p>
                  <p className="mt-1 text-2xl font-bold text-slate-900">{patientsQ.data?.pagination?.total ?? patients.length}</p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <p className="text-xs font-medium text-slate-500">Appointments</p>
                  <p className="mt-1 text-2xl font-bold text-slate-900">{appointments.length}</p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <p className="text-xs font-medium text-slate-500">Lab Orders</p>
                  <p className="mt-1 text-2xl font-bold text-slate-900">{labs.length}</p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <p className="text-xs font-medium text-slate-500">Invoices</p>
                  <p className="mt-1 text-2xl font-bold text-slate-900">{invoices.length}</p>
                </div>
              </div>
              {['admin', 'doctor', 'billing'].includes(user.role) && analyticsQ.data && (
                <AnalyticsCharts
                  source={analyticsQ.data.source}
                  overview={analyticsQ.data.data}
                  utilization={utilQ.data?.data?.data ?? []}
                  turnaround={tatQ.data?.data?.data ?? []}
                  population={popQ.data?.data ?? null}
                />
              )}
            </section>
          )}

          {activeTab === 'patients' && (
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h1 className="text-xl font-bold text-slate-900">Patients &amp; Consent Management</h1>
                <div className="flex flex-wrap gap-2">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-slate-400" />
                    <input
                      aria-label="Search patients"
                      placeholder="Search name or MRN..."
                      value={patSearch}
                      onChange={(e) => { setPatSearch(e.target.value); setPatPage(1); }}
                      className="rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-3 text-xs"
                    />
                  </div>
                  {['admin', 'receptionist'].includes(user.role) && (
                    <button type="button" onClick={() => setPatientModalOpen(true)} className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800">
                      <Plus className="h-4 w-4" /> Register Patient
                    </button>
                  )}
                </div>
              </div>

              <div tabIndex={0} role="region" aria-labelledby="patients-caption" className="table-wrapper">
                <table className="medicore-table">
                  <caption id="patients-caption" className="sr-only">Authorized patients directory</caption>
                  <thead>
                    <tr><th scope="col">Patient</th><th scope="col">MRN</th><th scope="col">DOB</th><th scope="col">Allergies</th><th scope="col">Actions</th></tr>
                  </thead>
                  <tbody>
                    {patients.map((p) => (
                      <tr key={p.id}>
                        <th scope="row">{p.fullName}</th>
                        <td><code>{p.mrn}</code></td>
                        <td>{p.dateOfBirth}</td>
                        <td>{Array.isArray(p.allergies) ? (p.allergies.join(', ') || 'None') : 'Restricted'}</td>
                        <td>
                          <button type="button" onClick={() => void handleInspectFhir(p.id)} className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
                            <FileText className="h-3.5 w-3.5" /> FHIR R4
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {user.role === 'patient' && user.patientId && (
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <h2 className="text-sm font-semibold text-slate-900">My Consent Controls</h2>
                  <p className="mt-1 text-xs text-slate-500">Changes take effect immediately across REST API, FHIR exchange, and AI retrieval.</p>
                  <div className="mt-4 grid gap-3 sm:grid-cols-2">
                    {(patientConsentsQ.data?.data ?? []).map((c) => (
                      <div key={c.scope} className="flex items-center justify-between rounded-lg border border-slate-200 p-3">
                        <div>
                          <p className="text-xs font-semibold text-slate-800">{c.scope}</p>
                          <p className="text-[11px] text-slate-500">{c.granted ? 'Granted' : 'Revoked'}</p>
                        </div>
                        <button type="button" onClick={() => void handleToggleConsent(user.patientId!, c.scope, !c.granted)} className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${c.granted ? 'bg-rose-50 text-rose-700' : 'bg-emerald-600 text-white'}`}>
                          {c.granted ? 'Revoke' : 'Grant'}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {fhirJson && (
                <div className="rounded-xl border border-teal-200 bg-teal-50/40 p-4">
                  <div className="flex justify-between">
                    <h2 className="text-xs font-semibold text-teal-900">FHIR R4 Mock Resource Payload</h2>
                    <button type="button" onClick={() => setFhirJson(null)} className="text-xs text-teal-700 underline">Close</button>
                  </div>
                  <pre className="mt-2 overflow-x-auto rounded bg-white p-3 text-xs">{fhirJson}</pre>
                </div>
              )}
            </section>
          )}

          {activeTab === 'appointments' && (
            <section className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h1 className="text-xl font-bold text-slate-900">Appointments, Slots &amp; Waitlist</h1>
                <div className="flex flex-wrap gap-2">
                  {['admin', 'receptionist', 'patient'].includes(user.role) && (
                    <button type="button" onClick={() => setWaitlistModalOpen(true)} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                      + Add Waitlist
                    </button>
                  )}
                  {['admin', 'receptionist', 'doctor', 'patient'].includes(user.role) && (
                    <button type="button" onClick={() => setBookModalOpen(true)} className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-2 text-xs font-semibold text-white hover:bg-teal-800">
                      <Plus className="h-4 w-4" /> Book Appointment
                    </button>
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Check Provider Slot Availability</h2>
                <div className="mt-2 flex flex-wrap gap-2">
                  <select aria-label="Doctor for slots" value={slotDoctorId} onChange={(e) => setSlotDoctorId(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5 text-xs">
                    {doctors.map((d) => <option key={d.id} value={d.id}>{d.fullName} ({d.timezone})</option>)}
                  </select>
                  <input aria-label="Slot date" type="date" value={slotDate} onChange={(e) => setSlotDate(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5 text-xs" />
                  <button type="button" onClick={() => void handleLookupSlots()} className="rounded bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700">Check Slots</button>
                </div>
                {slotResults.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {slotResults.slice(0, 12).map((s) => (
                      <span key={s.startsAt} className={`rounded px-2 py-1 text-[11px] font-medium ring-1 ${s.available ? 'bg-emerald-50 text-emerald-700 ring-emerald-200' : 'bg-rose-50 text-rose-700 ring-rose-200 line-through'}`}>
                        {s.startsAt.slice(11, 16)} UTC
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div tabIndex={0} role="region" aria-labelledby="appts-caption" className="table-wrapper">
                <table className="medicore-table">
                  <caption id="appts-caption" className="sr-only">Scheduled appointments</caption>
                  <thead><tr><th scope="col">Start (UTC)</th><th scope="col">TZ</th><th scope="col">Reason</th><th scope="col">Status</th><th scope="col">Actions</th></tr></thead>
                  <tbody>
                    {appointments.map((a) => (
                      <tr key={a.id}>
                        <th scope="row">{new Date(a.startsAt).toISOString().slice(0, 16).replace('T', ' ')}</th>
                        <td>{a.timezone}</td>
                        <td>{a.reason}</td>
                        <td><span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${badgeClass(a.status)}`}>{a.status}</span></td>
                        <td className="flex flex-wrap gap-1.5">
                          {a.status === 'scheduled' && user.role !== 'patient' && (
                            <button type="button" onClick={() => void handleUpdateApptStatus(a.id, 'checked_in')} className="rounded border border-slate-300 px-2 py-1 text-xs hover:bg-slate-50">Check In</button>
                          )}
                          {a.status === 'checked_in' && ['doctor', 'nurse', 'admin'].includes(user.role) && (
                            <button type="button" onClick={() => void handleUpdateApptStatus(a.id, 'in_progress')} className="rounded border border-sky-200 bg-sky-50 px-2 py-1 text-xs text-sky-700">Start</button>
                          )}
                          {a.status === 'in_progress' && ['doctor', 'admin'].includes(user.role) && (
                            <button type="button" onClick={() => void handleUpdateApptStatus(a.id, 'completed')} className="rounded border border-emerald-200 bg-emerald-50 px-2 py-1 text-xs text-emerald-700">Complete</button>
                          )}
                          {['scheduled', 'checked_in'].includes(a.status) && (
                            <button type="button" onClick={() => void handleUpdateApptStatus(a.id, 'cancelled')} className="rounded border border-rose-200 bg-rose-50 px-2 py-1 text-xs text-rose-700">Cancel</button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {['admin', 'receptionist', 'doctor', 'nurse'].includes(user.role) && (
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <h2 className="text-sm font-semibold text-slate-900">Waiting List ({waitlist.length})</h2>
                  <div className="mt-2 space-y-1.5">
                    {waitlist.length === 0 && <p className="text-xs text-slate-500">No patients waiting. Cancelling an overlapping appointment auto-offers the slot.</p>}
                    {waitlist.map((w) => (
                      <div key={w.id} className="flex items-center justify-between rounded border border-slate-100 bg-slate-50 px-3 py-2 text-xs">
                        <span>Priority {w.priority} • {w.reason}</span>
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${badgeClass(w.status)}`}>{w.status}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          {activeTab === 'clinical' && (
            <section className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h1 className="text-xl font-bold text-slate-900">Encounters, Diagnoses &amp; Prescriptions</h1>
                <div className="flex gap-2">
                  {['admin', 'doctor', 'nurse'].includes(user.role) && (
                    <button type="button" onClick={() => setEncModalOpen(true)} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold hover:bg-slate-50">+ New Encounter</button>
                  )}
                  {['admin', 'doctor'].includes(user.role) && (
                    <button type="button" onClick={() => setRxModalOpen(true)} className="rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800">+ Order Rx</button>
                  )}
                </div>
              </div>

              <div tabIndex={0} role="region" aria-labelledby="enc-caption" className="table-wrapper">
                <table className="medicore-table">
                  <caption id="enc-caption" className="sr-only">Clinical encounters</caption>
                  <thead><tr><th scope="col">Chief Complaint</th><th scope="col">Vitals</th><th scope="col">Diagnoses (ICD-10)</th><th scope="col">Status</th><th scope="col">Actions</th></tr></thead>
                  <tbody>
                    {encounters.map((e) => (
                      <tr key={e.id}>
                        <th scope="row">{e.chiefComplaint}</th>
                        <td><code>{JSON.stringify(e.vitals)}</code></td>
                        <td>{(e.diagnoses ?? []).map((d: any) => `${d.icd10Code}: ${d.description}`).join('; ') || '—'}</td>
                        <td><span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${badgeClass(e.status)}`}>{e.status}</span></td>
                        <td className="flex flex-wrap gap-1.5">
                          {['admin', 'doctor', 'nurse'].includes(user.role) && (
                            <button type="button" onClick={() => { setVitalsModalEnc(e); setVitalNotes(e.clinicalNotes ?? ''); }} className="rounded border border-slate-300 px-2 py-1 text-xs hover:bg-slate-50">Vitals</button>
                          )}
                          {['admin', 'doctor'].includes(user.role) && (
                            <button type="button" onClick={() => setDiagModalEnc(e)} className="rounded border border-teal-200 bg-teal-50 px-2 py-1 text-xs text-teal-800">+ ICD-10</button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div tabIndex={0} role="region" aria-labelledby="rx-caption" className="table-wrapper">
                <table className="medicore-table">
                  <caption id="rx-caption" className="sr-only">Prescriptions</caption>
                  <thead><tr><th scope="col">Medication</th><th scope="col">Dosage</th><th scope="col">Frequency</th><th scope="col">Status</th><th scope="col">Workflow</th></tr></thead>
                  <tbody>
                    {prescriptions.map((rx) => (
                      <tr key={rx.id}>
                        <th scope="row">{rx.medicationName}{rx.safetyWarning ? <p className="text-[10px] text-amber-700">{rx.safetyWarning}</p> : null}</th>
                        <td>{rx.dosage}</td>
                        <td>{rx.frequency}</td>
                        <td><span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${badgeClass(rx.status)}`}>{rx.status}</span></td>
                        <td className="flex gap-1.5">
                          {rx.status === 'ordered' && ['doctor', 'admin'].includes(user.role) && (
                            <button type="button" onClick={() => void handleUpdateRxStatus(rx.id, 'verified')} className="rounded border border-emerald-200 bg-emerald-50 px-2 py-1 text-xs text-emerald-700">Verify</button>
                          )}
                          {rx.status === 'verified' && ['doctor', 'admin'].includes(user.role) && (
                            <button type="button" onClick={() => void handleUpdateRxStatus(rx.id, 'dispensed')} className="rounded border border-sky-200 bg-sky-50 px-2 py-1 text-xs text-sky-700">Dispense</button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {activeTab === 'labs' && (
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h1 className="text-xl font-bold text-slate-900">Laboratory Orders &amp; Verified Results</h1>
                {['admin', 'doctor'].includes(user.role) && (
                  <button type="button" onClick={() => setLabOrderModalOpen(true)} className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800">
                    <Plus className="h-4 w-4" /> Order Lab Test
                  </button>
                )}
              </div>
              <div tabIndex={0} role="region" aria-labelledby="labs-caption" className="table-wrapper">
                <table className="medicore-table">
                  <caption id="labs-caption" className="sr-only">Laboratory orders</caption>
                  <thead><tr><th scope="col">Test</th><th scope="col">Priority</th><th scope="col">Status</th><th scope="col">Result</th><th scope="col">Actions</th></tr></thead>
                  <tbody>
                    {labs.map((lo) => (
                      <tr key={lo.id}>
                        <th scope="row">{lo.testCode} — {lo.testName}</th>
                        <td><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${badgeClass(lo.priority)}`}>{lo.priority}</span></td>
                        <td><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${badgeClass(lo.status)}`}>{lo.status}</span></td>
                        <td>{lo.result ? `${lo.result.numericValue ?? lo.result.textValue} ${lo.result.unit} (${lo.result.abnormalFlag})` : 'Pending'}</td>
                        <td className="flex flex-wrap gap-1.5">
                          {lo.status === 'ordered' && ['lab_tech', 'admin'].includes(user.role) && (
                            <button type="button" onClick={() => void handleAdvanceLabStatus(lo.id, 'collected')} className="rounded border border-slate-300 px-2 py-1 text-xs">Collect</button>
                          )}
                          {!lo.result && ['lab_tech', 'admin'].includes(user.role) && (
                            <button type="button" onClick={() => { setLabModalOrder(lo); setLabPatientId(lo.patientId); }} className="rounded bg-teal-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-teal-800">Verify Result</button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {activeTab === 'billing' && (
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h1 className="text-xl font-bold text-slate-900">Billing &amp; Invoices</h1>
                {['admin', 'billing'].includes(user.role) && (
                  <button type="button" onClick={() => setInvoiceModalOpen(true)} className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800">
                    <Plus className="h-4 w-4" /> Create Invoice
                  </button>
                )}
              </div>
              <div tabIndex={0} role="region" aria-labelledby="billing-caption" className="table-wrapper">
                <table className="medicore-table">
                  <caption id="billing-caption" className="sr-only">Invoices</caption>
                  <thead><tr><th scope="col">Invoice #</th><th scope="col">Total</th><th scope="col">Due Date</th><th scope="col">Status</th><th scope="col">Actions</th></tr></thead>
                  <tbody>
                    {invoices.map((inv) => (
                      <tr key={inv.id}>
                        <th scope="row"><code>{inv.invoiceNumber}</code></th>
                        <td>{formatCents(inv.totalCents, inv.currency)}</td>
                        <td>{inv.dueDate}</td>
                        <td><span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${badgeClass(inv.status)}`}>{inv.status}</span></td>
                        <td>
                          {inv.status === 'issued' && (
                            <button type="button" onClick={() => void handlePayInvoice(inv)} className="rounded bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-700">Pay (Sandbox)</button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {activeTab === 'staff' && (
            <section className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h1 className="text-xl font-bold text-slate-900">Staff &amp; Departments</h1>
                {user.role === 'admin' && (
                  <div className="flex gap-2">
                    <button type="button" onClick={() => setDeptModalOpen(true)} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold hover:bg-slate-50">+ Department</button>
                    <button type="button" onClick={() => setStaffModalOpen(true)} className="rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800">+ Staff Member</button>
                  </div>
                )}
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {depts.map((d) => (
                  <div key={d.id} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                    <p className="text-[11px] font-bold uppercase text-teal-700">{d.code}</p>
                    <p className="text-sm font-semibold text-slate-900">{d.name}</p>
                    <p className="mt-1 text-xs text-slate-500">{d.description}</p>
                  </div>
                ))}
              </div>
              <div tabIndex={0} role="region" aria-labelledby="staff-caption" className="table-wrapper">
                <table className="medicore-table">
                  <caption id="staff-caption" className="sr-only">Hospital staff directory</caption>
                  <thead><tr><th scope="col">Name</th><th scope="col">Role</th><th scope="col">Department</th><th scope="col">Specialty</th><th scope="col">Timezone</th></tr></thead>
                  <tbody>
                    {staff.map((s) => (
                      <tr key={s.id}>
                        <th scope="row">{s.fullName}</th>
                        <td><span className="uppercase text-[11px] font-semibold text-teal-700">{s.role}</span></td>
                        <td>{s.departmentName}</td>
                        <td>{s.specialty}</td>
                        <td>{s.timezone}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {activeTab === 'admin' && user.role === 'admin' && (
            <AdminPanel token={token} patients={patients} notify={notify} />
          )}
        </main>
      </div>

      {/* Modals */}
      <Modal open={bookModalOpen} title="Book Conflict-Checked Appointment" onClose={() => setBookModalOpen(false)}>
        <form onSubmit={(e) => void handleBookAppointment(e)} className="space-y-3">
          <select aria-label="Patient" value={bookPatientId} onChange={(e) => setBookPatientId(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
            {patients.map((p) => <option key={p.id} value={p.id}>{p.fullName} ({p.mrn})</option>)}
          </select>
          <select aria-label="Doctor" value={bookProviderId} onChange={(e) => setBookProviderId(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
            {doctors.map((d) => <option key={d.id} value={d.id}>{d.fullName} ({d.specialty})</option>)}
          </select>
          <input aria-label="Date and Time" type="datetime-local" required value={bookDate} onChange={(e) => setBookDate(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <input aria-label="Reason" required minLength={3} value={bookReason} onChange={(e) => setBookReason(e.target.value)} placeholder="Reason for visit" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <div className="flex justify-end gap-2"><button type="button" onClick={() => setBookModalOpen(false)} className="rounded-lg border px-4 py-2 text-xs font-semibold">Cancel</button><button type="submit" className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white">Book Slot</button></div>
        </form>
      </Modal>

      <Modal open={waitlistModalOpen} title="Add Patient to Waiting List" onClose={() => setWaitlistModalOpen(false)}>
        <form onSubmit={(e) => void handleAddWaitlist(e)} className="space-y-3">
          <select aria-label="Patient" value={bookPatientId} onChange={(e) => setBookPatientId(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
            {patients.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
          </select>
          <select aria-label="Doctor" value={bookProviderId} onChange={(e) => setBookProviderId(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
            {doctors.map((d) => <option key={d.id} value={d.id}>{d.fullName}</option>)}
          </select>
          <input aria-label="Reason" required value={bookReason} onChange={(e) => setBookReason(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <div className="flex justify-end gap-2"><button type="button" onClick={() => setWaitlistModalOpen(false)} className="rounded-lg border px-4 py-2 text-xs font-semibold">Cancel</button><button type="submit" className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white">Add to Waitlist</button></div>
        </form>
      </Modal>

      <Modal open={patientModalOpen} title="Register Synthetic Patient" onClose={() => setPatientModalOpen(false)}>
        <form onSubmit={(e) => void handleRegisterPatient(e)} className="space-y-3">
          <input required placeholder="Full Name" value={patName} onChange={(e) => setPatName(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <div className="grid grid-cols-2 gap-3">
            <input type="date" required value={patDob} onChange={(e) => setPatDob(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <select value={patSex} onChange={(e) => setPatSex(e.target.value as 'female' | 'male' | 'other')} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
              <option value="female">Female</option><option value="male">Male</option><option value="other">Other</option>
            </select>
          </div>
          <input type="email" placeholder="Email (optional)" value={patEmail} onChange={(e) => setPatEmail(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <input placeholder="Allergies (comma-separated, e.g. Penicillin)" value={patAllergies} onChange={(e) => setPatAllergies(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <div className="flex justify-end gap-2"><button type="button" onClick={() => setPatientModalOpen(false)} className="rounded-lg border px-4 py-2 text-xs font-semibold">Cancel</button><button type="submit" className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white">Create</button></div>
        </form>
      </Modal>

      <Modal open={encModalOpen} title="Create Clinical Encounter" onClose={() => setEncModalOpen(false)}>
        <form onSubmit={(e) => void handleCreateEncounter(e)} className="space-y-3">
          <select aria-label="Patient" value={encPatientId} onChange={(e) => setEncPatientId(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
            {patients.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
          </select>
          <input required minLength={3} placeholder="Chief complaint (synthetic)" value={encComplaint} onChange={(e) => setEncComplaint(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <div className="grid grid-cols-2 gap-3">
            <input placeholder="BP (e.g. 120/80)" value={vitalBp} onChange={(e) => setVitalBp(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input placeholder="HR (bpm)" type="number" value={vitalHr} onChange={(e) => setVitalHr(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
          <div className="flex justify-end gap-2"><button type="button" onClick={() => setEncModalOpen(false)} className="rounded-lg border px-4 py-2 text-xs font-semibold">Cancel</button><button type="submit" className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white">Create</button></div>
        </form>
      </Modal>

      <Modal open={Boolean(vitalsModalEnc)} title="Update Vitals & Clinical Notes" onClose={() => setVitalsModalEnc(null)}>
        <form onSubmit={(e) => void handleUpdateVitals(e)} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <input placeholder="BP" value={vitalBp} onChange={(e) => setVitalBp(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input placeholder="Heart Rate" type="number" value={vitalHr} onChange={(e) => setVitalHr(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
          <textarea placeholder="Clinical care notes" value={vitalNotes} onChange={(e) => setVitalNotes(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" rows={3} />
          <div className="flex justify-end gap-2"><button type="button" onClick={() => setVitalsModalEnc(null)} className="rounded-lg border px-4 py-2 text-xs font-semibold">Cancel</button><button type="submit" className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white">Save</button></div>
        </form>
      </Modal>

      <Modal open={Boolean(diagModalEnc)} title="Add ICD-10 Diagnosis" onClose={() => setDiagModalEnc(null)}>
        <form onSubmit={(e) => void handleAddDiagnosis(e)} className="space-y-3">
          <input required placeholder="ICD-10 Code (e.g. I10)" value={diagCode} onChange={(e) => setDiagCode(e.target.value.toUpperCase())} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <input required placeholder="Description" value={diagDesc} onChange={(e) => setDiagDesc(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <select value={diagSeverity} onChange={(e) => setDiagSeverity(e.target.value as any)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
            <option value="mild">Mild</option><option value="moderate">Moderate</option><option value="severe">Severe</option><option value="critical">Critical</option>
          </select>
          <div className="flex justify-end gap-2"><button type="button" onClick={() => setDiagModalEnc(null)} className="rounded-lg border px-4 py-2 text-xs font-semibold">Cancel</button><button type="submit" className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white">Record</button></div>
        </form>
      </Modal>

      <Modal open={rxModalOpen} title="Order Prescription (Allergy-Checked)" onClose={() => setRxModalOpen(false)}>
        <form onSubmit={(e) => void handleCreateRx(e)} className="space-y-3">
          <select aria-label="Encounter" value={rxEncId} onChange={(e) => setRxEncId(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
            {encounters.map((enc) => <option key={enc.id} value={enc.id}>{enc.chiefComplaint}</option>)}
          </select>
          <input required placeholder="Medication (try Amoxicillin to test Penicillin conflict)" value={rxMed} onChange={(e) => setRxMed(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <div className="grid grid-cols-2 gap-3">
            <input required placeholder="Dosage" value={rxDose} onChange={(e) => setRxDose(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input required placeholder="Frequency" value={rxFreq} onChange={(e) => setRxFreq(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-600">
            <input type="checkbox" checked={rxOverride} onChange={(e) => setRxOverride(e.target.checked)} /> Clinician override allergy warning (audited)
          </label>
          <div className="flex justify-end gap-2"><button type="button" onClick={() => setRxModalOpen(false)} className="rounded-lg border px-4 py-2 text-xs font-semibold">Cancel</button><button type="submit" className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white">Order Rx</button></div>
        </form>
      </Modal>

      <Modal open={labOrderModalOpen} title="Create Laboratory Order" onClose={() => setLabOrderModalOpen(false)}>
        <form onSubmit={(e) => void handleCreateLabOrder(e)} className="space-y-3">
          <select aria-label="Encounter" value={loEncId} onChange={(e) => setLoEncId(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
            {encounters.map((enc) => <option key={enc.id} value={enc.id}>{enc.chiefComplaint}</option>)}
          </select>
          <div className="grid grid-cols-2 gap-3">
            <input required placeholder="Test Code (e.g. HBA1C)" value={loCode} onChange={(e) => setLoCode(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <select value={loPriority} onChange={(e) => setLoPriority(e.target.value as any)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
              <option value="routine">Routine</option><option value="urgent">Urgent</option><option value="stat">STAT</option>
            </select>
          </div>
          <input required placeholder="Test Name" value={loName} onChange={(e) => setLoName(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <div className="flex justify-end gap-2"><button type="button" onClick={() => setLabOrderModalOpen(false)} className="rounded-lg border px-4 py-2 text-xs font-semibold">Cancel</button><button type="submit" className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white">Order</button></div>
        </form>
      </Modal>

      <Modal open={Boolean(labModalOrder)} title={`Verify Lab Result: ${labModalOrder?.testName ?? ''}`} onClose={() => setLabModalOrder(null)}>
        <form onSubmit={(e) => void handleSubmitLabResult(e)} className="space-y-3">
          <label className="block text-xs font-semibold text-slate-700">Confirm Patient ID (Mismatch Guard)</label>
          <select value={labPatientId} onChange={(e) => setLabPatientId(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
            {patients.map((p) => <option key={p.id} value={p.id}>{p.fullName} ({p.mrn})</option>)}
          </select>
          <div className="grid grid-cols-2 gap-3">
            <input type="number" step="0.01" required placeholder="Value" value={labVal} onChange={(e) => setLabVal(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input required placeholder="Unit" value={labUnit} onChange={(e) => setLabUnit(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input type="number" step="0.01" placeholder="Ref Low" value={labLow} onChange={(e) => setLabLow(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input type="number" step="0.01" placeholder="Ref High" value={labHigh} onChange={(e) => setLabHigh(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
          <div className="flex justify-end gap-2"><button type="button" onClick={() => setLabModalOrder(null)} className="rounded-lg border px-4 py-2 text-xs font-semibold">Cancel</button><button type="submit" className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white">Verify &amp; Lock</button></div>
        </form>
      </Modal>

      <Modal open={invoiceModalOpen} title="Create Itemized Invoice" onClose={() => setInvoiceModalOpen(false)}>
        <form onSubmit={(e) => void handleCreateInvoice(e)} className="space-y-3">
          <select aria-label="Patient" value={invPatientId} onChange={(e) => setInvPatientId(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
            {patients.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
          </select>
          <input required placeholder="Line item description" value={invDesc} onChange={(e) => setInvDesc(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <div className="grid grid-cols-2 gap-3">
            <input required placeholder="CPT Code" value={invCode} onChange={(e) => setInvCode(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input type="number" min="1" required placeholder="Amount (cents)" value={invCents} onChange={(e) => setInvCents(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
          <div className="flex justify-end gap-2"><button type="button" onClick={() => setInvoiceModalOpen(false)} className="rounded-lg border px-4 py-2 text-xs font-semibold">Cancel</button><button type="submit" className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white">Issue Invoice</button></div>
        </form>
      </Modal>

      <Modal open={deptModalOpen} title="Create Hospital Department" onClose={() => setDeptModalOpen(false)}>
        <form onSubmit={(e) => void handleCreateDept(e)} className="space-y-3">
          <input required placeholder="Code (e.g. RAD)" value={deptCode} onChange={(e) => setDeptCode(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <input required placeholder="Department Name" value={deptName} onChange={(e) => setDeptName(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <div className="flex justify-end gap-2"><button type="button" onClick={() => setDeptModalOpen(false)} className="rounded-lg border px-4 py-2 text-xs font-semibold">Cancel</button><button type="submit" className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white">Create</button></div>
        </form>
      </Modal>

      <Modal open={staffModalOpen} title="Register Staff Member" onClose={() => setStaffModalOpen(false)}>
        <form onSubmit={(e) => void handleCreateStaff(e)} className="space-y-3">
          <input required placeholder="Full Name" value={staffName} onChange={(e) => setStaffName(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <input type="email" required placeholder="Work Email" value={staffEmail} onChange={(e) => setStaffEmail(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <div className="grid grid-cols-2 gap-3">
            <select value={staffRole} onChange={(e) => setStaffRole(e.target.value as any)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
              <option value="doctor">Doctor</option><option value="nurse">Nurse</option><option value="receptionist">Receptionist</option><option value="lab_tech">Lab Tech</option><option value="billing">Billing</option>
            </select>
            <select value={staffDeptId} onChange={(e) => setStaffDeptId(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
              {depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </div>
          <input placeholder="Specialty" value={staffSpec} onChange={(e) => setStaffSpec(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <div className="flex justify-end gap-2"><button type="button" onClick={() => setStaffModalOpen(false)} className="rounded-lg border px-4 py-2 text-xs font-semibold">Cancel</button><button type="submit" className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white">Create</button></div>
        </form>
      </Modal>

      <AiAssistantDrawer
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        token={token}
        user={user}
        approvals={approvalsQ.data?.data ?? []}
        onRefreshApprovals={() => void qc.invalidateQueries({ queryKey: ['approvals'] })}
        defaultPatientId={patients[0]?.id}
        defaultProviderId={doctors[0]?.id}
      />
    </div>
  );
}
