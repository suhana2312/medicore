'use client';

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, Send, ShieldAlert, Trash2 } from 'lucide-react';
import { apiFetch, badgeClass } from '@/lib/api';

interface AdminPanelProps {
  token: string;
  patients: Array<{ id: string; fullName: string }>;
  notify: (kind: 'ok' | 'error', msg: string) => void;
}

export function AdminPanel({ token, patients, notify }: AdminPanelProps) {
  const qc = useQueryClient();
  const [auditOutcome, setAuditOutcome] = useState('');
  const [auditAction, setAuditAction] = useState('');
  const [notifPatientId, setNotifPatientId] = useState('');
  const [notifChannel, setNotifChannel] = useState<'email' | 'sms'>('email');
  const [notifBody, setNotifBody] = useState('Reminder: please review your upcoming appointment in MediCore.');
  const [docTitle, setDocTitle] = useState('');
  const [docSourceId, setDocSourceId] = useState('');
  const [docContent, setDocContent] = useState('');
  const [fhirSyncId, setFhirSyncId] = useState('');

  const auditQ = useQuery({
    queryKey: ['audit', auditOutcome, auditAction],
    queryFn: () =>
      apiFetch<{ data: Array<any>; pagination: { total: number } }>(
        `/audit-logs?limit=30&outcome=${encodeURIComponent(auditOutcome)}&action=${encodeURIComponent(auditAction)}`,
        { token }
      ),
  });
  const flagsQ = useQuery({
    queryKey: ['flags'],
    queryFn: () => apiFetch<{ data: { runtimeFlags: any; incidentFlags: any } }>('/admin/flags', { token }),
  });
  const notifsQ = useQuery({
    queryKey: ['notifications'],
    queryFn: () => apiFetch<{ data: Array<any> }>('/notifications', { token }),
  });
  const fhirQ = useQuery({
    queryKey: ['fhir-mappings'],
    queryFn: () => apiFetch<{ data: Array<any>; fhirMode: string }>('/fhir/mappings', { token }),
  });
  const aiDocsQ = useQuery({
    queryKey: ['ai-docs'],
    queryFn: () => apiFetch<{ data: Array<any> }>('/ai/documents', { token }),
  });
  const aiReqsQ = useQuery({
    queryKey: ['ai-reqs'],
    queryFn: () => apiFetch<{ data: Array<any> }>('/ai/requests', { token }),
  });

  async function updateFlags(body: Record<string, unknown>, msg: string) {
    try {
      await apiFetch('/admin/flags', { method: 'POST', token, body: JSON.stringify(body) });
      notify('ok', msg);
      await qc.invalidateQueries({ queryKey: ['flags'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Flag update failed.');
    }
  }

  async function toggleIncident(key: string, val: boolean) {
    try {
      await apiFetch('/admin/incidents', { method: 'POST', token, body: JSON.stringify({ [key]: val }) });
      notify('ok', `Incident '${key}' set to ${String(val)}.`);
      await qc.invalidateQueries({ queryKey: ['flags'] });
      await qc.invalidateQueries({ queryKey: ['audit'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Incident toggle failed.');
    }
  }

  async function sendTestNotification(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/notifications', {
        method: 'POST',
        token,
        headers: { 'Idempotency-Key': `admin-notif-${Date.now()}` },
        body: JSON.stringify({
          patientId: notifPatientId || patients[0]?.id,
          channel: notifChannel,
          subject: 'MediCore Care Reminder',
          body: notifBody,
        }),
      });
      notify('ok', 'Notification queued (consent verified).');
      await qc.invalidateQueries({ queryKey: ['notifications'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Notification blocked.');
    }
  }

  async function processOutbox() {
    try {
      const res = await apiFetch<{ data: { processed: number; deadLettered: number } }>('/notifications/process', {
        method: 'POST',
        token,
      });
      notify('ok', `Outbox processed: ${res.data.processed} sent, ${res.data.deadLettered} dead-lettered.`);
      await qc.invalidateQueries({ queryKey: ['notifications'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Outbox process failed.');
    }
  }

  async function ingestDoc(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/ai/documents', {
        method: 'POST',
        token,
        body: JSON.stringify({
          sourceType: 'sop',
          sourceId: docSourceId || `SOP-${Date.now()}`,
          title: docTitle,
          content: docContent,
          allowedRoles: ['admin', 'doctor', 'nurse', 'receptionist'],
        }),
      });
      notify('ok', 'Knowledge document chunked & indexed for RAG.');
      setDocTitle('');
      setDocSourceId('');
      setDocContent('');
      await qc.invalidateQueries({ queryKey: ['ai-docs'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Document ingestion failed.');
    }
  }

  async function revokeDoc(id: string) {
    try {
      await apiFetch(`/ai/documents/${id}/revoke`, { method: 'POST', token });
      notify('ok', 'Document revoked and immediately excluded from RAG.');
      await qc.invalidateQueries({ queryKey: ['ai-docs'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Revoke failed.');
    }
  }

  async function triggerFhirSync() {
    const pid = fhirSyncId || patients[0]?.id;
    if (!pid) return;
    try {
      await apiFetch(`/fhir/sync/Patient/${pid}`, { method: 'POST', token });
      notify('ok', 'Patient synced to FHIR R4 mock registry.');
      await qc.invalidateQueries({ queryKey: ['fhir-mappings'] });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'FHIR sync blocked (check consent).');
    }
  }

  const rt = flagsQ.data?.data.runtimeFlags;
  const inc = flagsQ.data?.data.incidentFlags;

  return (
    <div className="space-y-6">
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h2 className="text-sm font-semibold text-slate-900">AI Governance &amp; Prompt Rollback</h2>
          {rt && (
            <div className="mt-3 space-y-3 text-xs">
              <p className="text-slate-600">
                Status: <strong>{rt.aiEnabled ? 'ENABLED' : 'DISABLED'}</strong> • Active Prompt:{' '}
                <code>{rt.activePromptVersion}</code> • Logged AI requests: <strong>{(aiReqsQ.data?.data ?? []).length}</strong>
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void updateFlags({ aiEnabled: !rt.aiEnabled }, `AI ${!rt.aiEnabled ? 'enabled' : 'disabled'}.`)}
                  className={`rounded-lg px-3 py-1.5 font-semibold text-white ${rt.aiEnabled ? 'bg-rose-600 hover:bg-rose-700' : 'bg-emerald-600 hover:bg-emerald-700'}`}
                >
                  {rt.aiEnabled ? 'Disable AI (Kill Switch)' : 'Enable AI'}
                </button>
                <button
                  type="button"
                  onClick={() => void updateFlags({ activePromptVersion: rt.activePromptVersion === 'v1.1.0' ? 'v1.0.0' : 'v1.1.0' }, 'Prompt version switched.')}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Switch Prompt ({rt.activePromptVersion === 'v1.1.0' ? 'Rollback to v1.0.0' : 'Promote v1.1.0'})
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-4 shadow-sm">
          <h2 className="flex items-center gap-1.5 text-sm font-semibold text-amber-900">
            <ShieldAlert className="h-4 w-4" /> Incident Simulation (Assessment 15)
          </h2>
          {inc && (
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" onClick={() => void toggleIncident('simulatedAiDown', !inc.simulatedAiDown)} className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100">
                AI Outage: {String(inc.simulatedAiDown)}
              </button>
              <button type="button" onClick={() => void toggleIncident('simulatedDbDown', !inc.simulatedDbDown)} className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100">
                DB Outage: {String(inc.simulatedDbDown)}
              </button>
              <button type="button" onClick={() => void toggleIncident('simulatedRunawayToolLoop', !inc.simulatedRunawayToolLoop)} className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100">
                Runaway Loop: {String(inc.simulatedRunawayToolLoop)}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Notifications Outbox + FHIR Sync */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Notifications Sandbox Outbox</h2>
            <button type="button" onClick={() => void processOutbox()} className="rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white hover:bg-slate-700">
              Process Queue
            </button>
          </div>
          <form onSubmit={(e) => void sendTestNotification(e)} className="grid gap-2 sm:grid-cols-3">
            <select aria-label="Notification patient" value={notifPatientId} onChange={(e) => setNotifPatientId(e.target.value)} className="rounded border border-slate-300 px-2 py-1.5 text-xs">
              {patients.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
            </select>
            <select aria-label="Notification channel" value={notifChannel} onChange={(e) => setNotifChannel(e.target.value as 'email' | 'sms')} className="rounded border border-slate-300 px-2 py-1.5 text-xs">
              <option value="email">Email (Sandbox)</option>
              <option value="sms">SMS (Sandbox)</option>
            </select>
            <button type="submit" className="inline-flex items-center justify-center gap-1 rounded bg-teal-700 px-2 py-1.5 text-xs font-semibold text-white hover:bg-teal-800">
              <Send className="h-3.5 w-3.5" /> Queue
            </button>
            <input aria-label="Notification body" value={notifBody} onChange={(e) => setNotifBody(e.target.value)} className="sm:col-span-3 rounded border border-slate-300 px-2.5 py-1.5 text-xs" />
          </form>
          <div className="max-h-40 overflow-y-auto space-y-1.5">
            {(notifsQ.data?.data ?? []).slice(0, 6).map((n) => (
              <div key={n.id} className="flex items-center justify-between rounded border border-slate-100 bg-slate-50 px-2.5 py-1.5 text-[11px]">
                <span className="truncate pr-2">{n.channel.toUpperCase()}: {n.recipient} — {n.body}</span>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${badgeClass(n.status)}`}>{n.status}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">FHIR R4 Exchange Mappings</h2>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">{fhirQ.data?.fhirMode ?? 'local_mock'}</span>
          </div>
          <div className="flex gap-2">
            <select aria-label="Patient to sync" value={fhirSyncId} onChange={(e) => setFhirSyncId(e.target.value)} className="flex-1 rounded border border-slate-300 px-2 py-1.5 text-xs">
              {patients.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
            </select>
            <button type="button" onClick={() => void triggerFhirSync()} className="rounded bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800">
              Sync Patient
            </button>
          </div>
          <div className="max-h-40 overflow-y-auto space-y-1.5">
            {(fhirQ.data?.data ?? []).map((m) => (
              <div key={m.id} className="flex items-center justify-between rounded border border-slate-100 bg-slate-50 px-2.5 py-1.5 text-[11px]">
                <span><code>{m.resourceType}</code> → <code>{m.fhirId}</code> (v{m.versionId})</span>
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${badgeClass(m.syncStatus)}`}>{m.syncStatus}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* RAG Knowledge Documents Registry */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
        <h2 className="text-sm font-semibold text-slate-900">RAG Knowledge Base Documents</h2>
        <form onSubmit={(e) => void ingestDoc(e)} className="grid gap-2 sm:grid-cols-4">
          <input required placeholder="Source ID (e.g. SOP-LAB-02)" value={docSourceId} onChange={(e) => setDocSourceId(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5 text-xs" />
          <input required placeholder="Document title" value={docTitle} onChange={(e) => setDocTitle(e.target.value)} className="sm:col-span-2 rounded border border-slate-300 px-2.5 py-1.5 text-xs" />
          <button type="submit" className="rounded bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800">Index Document</button>
          <input required minLength={10} placeholder="Approved operational text to chunk & embed..." value={docContent} onChange={(e) => setDocContent(e.target.value)} className="sm:col-span-4 rounded border border-slate-300 px-2.5 py-1.5 text-xs" />
        </form>
        <div className="max-h-44 overflow-y-auto space-y-1.5">
          {(aiDocsQ.data?.data ?? []).map((d) => (
            <div key={d.id} className="flex items-center justify-between rounded border border-slate-100 bg-slate-50 px-3 py-1.5 text-xs">
              <span><strong>{d.sourceId}</strong> — {d.title} (v{d.version})</span>
              <div className="flex items-center gap-2">
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${badgeClass(d.status)}`}>{d.status}</span>
                {d.status === 'active' && (
                  <button type="button" aria-label={`Revoke ${d.sourceId}`} onClick={() => void revokeDoc(d.id)} className="rounded p-1 text-rose-600 hover:bg-rose-50">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Audit Logs with filters */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">
            Append-Only Audit Logs ({auditQ.data?.pagination.total ?? 0})
          </h2>
          <div className="flex flex-wrap gap-2">
            <select aria-label="Filter audit outcome" value={auditOutcome} onChange={(e) => setAuditOutcome(e.target.value)} className="rounded border border-slate-300 bg-white px-2 py-1 text-xs">
              <option value="">All outcomes</option>
              <option value="allowed">Allowed</option>
              <option value="denied">Denied</option>
              <option value="error">Error</option>
            </select>
            <input aria-label="Filter audit action" placeholder="Action keyword..." value={auditAction} onChange={(e) => setAuditAction(e.target.value)} className="rounded border border-slate-300 bg-white px-2 py-1 text-xs" />
            <button type="button" onClick={() => void qc.invalidateQueries({ queryKey: ['audit'] })} className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold hover:bg-slate-50">
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </button>
          </div>
        </div>
        <div tabIndex={0} role="region" aria-labelledby="audit-caption" className="table-wrapper">
          <table className="medicore-table">
            <caption id="audit-caption" className="sr-only">Append-only audit logs</caption>
            <thead>
              <tr>
                <th scope="col">Time (UTC)</th>
                <th scope="col">Action</th>
                <th scope="col">Role</th>
                <th scope="col">Resource</th>
                <th scope="col">Outcome</th>
                <th scope="col">Correlation ID</th>
              </tr>
            </thead>
            <tbody>
              {(auditQ.data?.data ?? []).map((log) => (
                <tr key={log.id}>
                  <th scope="row">{new Date(log.createdAt).toISOString().slice(11, 19)}</th>
                  <td><code>{log.action}</code></td>
                  <td>{log.actorRole ?? 'system'}</td>
                  <td>{log.resourceType}</td>
                  <td><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${badgeClass(log.outcome)}`}>{log.outcome}</span></td>
                  <td><code className="text-[11px]">{log.correlationId.slice(0, 12)}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
