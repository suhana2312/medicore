'use client';

import { useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Send,
  Square,
  ThumbsDown,
  ThumbsUp,
  X,
  XCircle,
} from 'lucide-react';
import { API_BASE, type AuthUser, apiFetch, badgeClass } from '@/lib/api';

interface Citation {
  sourceId: string;
  title: string;
  score: number;
  snippet: string;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations?: Citation[];
  requestId?: string;
  confidence?: string;
  fallbackUsed?: boolean;
  feedbackGiven?: 'up' | 'down';
}

interface Approval {
  id: string;
  toolName: string;
  proposedSummary: string;
  status: string;
  createdAt: string;
}

interface AiAssistantDrawerProps {
  open: boolean;
  onClose: () => void;
  token: string;
  user: AuthUser;
  approvals: Approval[];
  onRefreshApprovals: () => void;
  defaultPatientId?: string;
  defaultProviderId?: string;
}

export function AiAssistantDrawer({
  open,
  onClose,
  token,
  user,
  approvals,
  onRefreshApprovals,
  defaultPatientId,
  defaultProviderId,
}: AiAssistantDrawerProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content:
        'MediCore Operations Assistant ready. Responses are grounded strictly in records permitted by your role and active patient consent.',
      citations: [],
    },
  ]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [correctionNote, setCorrectionNote] = useState('');
  const [agentNotice, setAgentNotice] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  if (!open) return null;

  async function sendStreamMessage(query: string) {
    if (!query.trim()) return;
    setError(null);
    const userMsg: ChatMessage = { id: `u-${Date.now()}`, role: 'user', content: query };
    const assistantId = `a-${Date.now()}`;
    setMessages((prev) => [...prev, userMsg, { id: assistantId, role: 'assistant', content: '' }]);
    setInput('');
    setStreaming(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch(`${API_BASE}/ai/chat/stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ message: query }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody?.error?.message ?? `AI service unavailable (${res.status})`);
      }

      const reader = res.body?.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split('\n\n');
        buffer = events.pop() ?? '';
        for (const evt of events) {
          const lines = evt.split('\n');
          const eventLine = lines.find((l) => l.startsWith('event:'));
          const dataLine = lines.find((l) => l.startsWith('data:'));
          if (!dataLine) continue;
          const payload = JSON.parse(dataLine.slice(5).trim());
          if (eventLine?.includes('token')) {
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, content: m.content + payload.delta } : m))
            );
          } else if (eventLine?.includes('done')) {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      content: payload.answer,
                      citations: payload.citations,
                      requestId: payload.requestId,
                      confidence: payload.confidence,
                      fallbackUsed: payload.fallbackUsed,
                    }
                  : m
              )
            );
          }
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, content: `${m.content} [cancelled]` } : m))
        );
      } else {
        const msg = err instanceof Error ? err.message : 'AI service error.';
        setError(msg);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? { ...m, content: `Unable to reach AI assistant: ${msg}. Core workflows remain usable.` }
              : m
          )
        );
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  }

  async function submitFeedback(requestId: string, rating: 'up' | 'down', msgId: string) {
    try {
      await apiFetch('/ai/feedback', {
        method: 'POST',
        token,
        body: JSON.stringify({ requestId, rating, correctionNote: correctionNote || undefined }),
      });
      setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, feedbackGiven: rating } : m)));
      setCorrectionNote('');
    } catch {
      setError('Could not save feedback.');
    }
  }

  async function triggerAgentProposal() {
    if (!defaultPatientId || !defaultProviderId) return;
    setAgentNotice(null);
    try {
      const start = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);
      start.setUTCHours(15, 0, 0, 0);
      const end = new Date(start.getTime() + 30 * 60 * 1000);
      const res = await apiFetch<{ data: { run: { status: string }; approval?: { id: string } } }>('/agent/runs', {
        method: 'POST',
        token,
        headers: { 'Idempotency-Key': `ui-agent-${Date.now()}` },
        body: JSON.stringify({
          goal: 'Propose follow-up appointment via bounded agent',
          requestedAction: {
            toolName: 'propose_appointment_booking',
            args: {
              patientId: defaultPatientId,
              providerId: defaultProviderId,
              startsAt: start.toISOString(),
              endsAt: end.toISOString(),
              reason: 'Agent-proposed follow-up review',
            },
          },
        }),
      });
      setAgentNotice(`Agent paused (${res.data.run.status}). Review approval below.`);
      onRefreshApprovals();
    } catch (err) {
      setAgentNotice(err instanceof Error ? err.message : 'Agent proposal failed.');
    }
  }

  async function handleDecision(id: string, decision: 'approved' | 'rejected') {
    try {
      await apiFetch(`/agent/approvals/${id}/decision`, {
        method: 'POST',
        token,
        body: JSON.stringify({ decision, note: `Reviewed by ${user.fullName}` }),
      });
      setAgentNotice(`Approval ${decision}.`);
      onRefreshApprovals();
    } catch (err) {
      setAgentNotice(err instanceof Error ? err.message : 'Decision failed.');
    }
  }

  const canApprove = ['admin', 'doctor', 'receptionist'].includes(user.role);

  return (
    <aside
      aria-label="AI Operations Assistant"
      className="fixed inset-y-0 right-0 z-40 flex w-full max-w-md flex-col border-l border-slate-200 bg-white shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-slate-200 bg-teal-900 px-4 py-3 text-white">
        <div className="flex items-center gap-2">
          <Bot className="h-5 w-5 text-teal-300" aria-hidden="true" />
          <div>
            <h2 className="text-sm font-semibold">AI Operations Assistant</h2>
            <p className="text-[11px] text-teal-200">Grounded • Role &amp; Consent Scoped • Streaming</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close AI assistant"
          className="rounded-lg p-1.5 text-teal-100 hover:bg-teal-800"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {error && (
        <div role="alert" className="flex items-start gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {messages.map((m) => (
          <div
            key={m.id}
            className={`rounded-xl p-3 text-xs leading-relaxed ${
              m.role === 'user'
                ? 'ml-8 bg-teal-700 text-white'
                : 'mr-4 border border-slate-200 bg-slate-50 text-slate-800'
            }`}
          >
            <p className="whitespace-pre-wrap">{m.content || (streaming ? 'Thinking...' : '')}</p>
            {m.citations && m.citations.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {m.citations.map((c) => (
                  <span
                    key={`${m.id}-${c.sourceId}`}
                    className="rounded bg-white px-1.5 py-0.5 text-[10px] font-medium text-teal-800 ring-1 ring-teal-200"
                    title={c.title}
                  >
                    Source: {c.sourceId}
                  </span>
                ))}
              </div>
            )}
            {m.role === 'assistant' && m.requestId && (
              <div className="mt-2 flex items-center gap-2 border-t border-slate-200 pt-2">
                <span className="text-[10px] text-slate-500">
                  Confidence: {m.confidence ?? 'n/a'} {m.fallbackUsed ? '(fallback)' : ''}
                </span>
                <div className="ml-auto flex items-center gap-1">
                  <button
                    type="button"
                    aria-label="Helpful response"
                    onClick={() => void submitFeedback(m.requestId!, 'up', m.id)}
                    className={`rounded p-1 ${m.feedbackGiven === 'up' ? 'bg-emerald-100 text-emerald-700' : 'text-slate-400 hover:text-slate-700'}`}
                  >
                    <ThumbsUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Inaccurate response"
                    onClick={() => void submitFeedback(m.requestId!, 'down', m.id)}
                    className={`rounded p-1 ${m.feedbackGiven === 'down' ? 'bg-rose-100 text-rose-700' : 'text-slate-400 hover:text-slate-700'}`}
                  >
                    <ThumbsDown className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}

        {canApprove && (
          <section className="rounded-xl border border-slate-200 bg-white p-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-900">Agent HITL Approval Queue</h3>
              <button
                type="button"
                onClick={() => void triggerAgentProposal()}
                className="rounded-md bg-slate-900 px-2 py-1 text-[10px] font-semibold text-white hover:bg-slate-700"
              >
                Demo Booking Proposal
              </button>
            </div>
            {agentNotice && (
              <p role="status" className="mt-1.5 text-[11px] text-teal-700">
                {agentNotice}
              </p>
            )}
            <div className="mt-2 space-y-2">
              {approvals.length === 0 && (
                <p className="text-[11px] text-slate-500">No agent approval requests yet.</p>
              )}
              {approvals.slice(0, 4).map((a) => (
                <div key={a.id} className="rounded-lg border border-slate-200 bg-slate-50 p-2 text-[11px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-800">{a.toolName}</span>
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${badgeClass(a.status)}`}>
                      {a.status}
                    </span>
                  </div>
                  <p className="mt-1 text-slate-600">{a.proposedSummary}</p>
                  {a.status === 'pending' && (
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        onClick={() => void handleDecision(a.id, 'approved')}
                        className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-[10px] font-semibold text-white hover:bg-emerald-700"
                      >
                        <CheckCircle2 className="h-3 w-3" /> Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDecision(a.id, 'rejected')}
                        className="inline-flex items-center gap-1 rounded bg-rose-600 px-2 py-1 text-[10px] font-semibold text-white hover:bg-rose-700"
                      >
                        <XCircle className="h-3 w-3" /> Reject
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}
      </div>

      <div className="border-t border-slate-200 bg-slate-50 p-3">
        <div className="mb-2 flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => void sendStreamMessage('What is the Potassium BMP-7 reference range?')}
            className="rounded-full bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-teal-50"
          >
            Lab Reference Ranges
          </button>
          <button
            type="button"
            onClick={() => void sendStreamMessage('Explain SOP-APPT-01 booking conflict policy')}
            className="rounded-full bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-teal-50"
          >
            Conflict SOP
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendStreamMessage(input);
          }}
          className="flex gap-2"
        >
          <label htmlFor="ai-prompt" className="sr-only">Ask the AI assistant</label>
          <input
            id="ai-prompt"
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about authorized records or SOPs..."
            className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
          />
          {streaming ? (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              aria-label="Cancel streaming response"
              className="rounded-lg bg-rose-600 px-3 py-2 text-white hover:bg-rose-700"
            >
              <Square className="h-4 w-4" />
            </button>
          ) : (
            <button
              type="submit"
              aria-label="Send message"
              className="rounded-lg bg-teal-700 px-3 py-2 text-white hover:bg-teal-800"
            >
              <Send className="h-4 w-4" />
            </button>
          )}
        </form>
        <input
          type="text"
          aria-label="Optional correction note for feedback"
          value={correctionNote}
          onChange={(e) => setCorrectionNote(e.target.value)}
          placeholder="Optional correction note before clicking thumbs up/down..."
          className="mt-2 w-full rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] text-slate-600"
        />
      </div>
    </aside>
  );
}
