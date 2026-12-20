'use client';

import { useState } from 'react';
import { Activity, Eye, EyeOff, Lock, ShieldCheck } from 'lucide-react';
import { API_BASE, DEMO_ACCOUNTS, type AuthUser, apiFetch } from '@/lib/api';

interface LoginScreenProps {
  onLogin: (payload: { accessToken: string; refreshToken: string; user: AuthUser }) => void;
}

export function LoginScreen({ onLogin }: LoginScreenProps) {
  const [email, setEmail] = useState('admin@medicore.demo');
  const [password, setPassword] = useState('Medicore!2026');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submitLogin(targetEmail: string, targetPassword: string) {
    setError(null);
    setLoading(true);
    try {
      const data = await apiFetch<{ accessToken: string; refreshToken: string; user: AuthUser }>(
        '/auth/login',
        {
          method: 'POST',
          body: JSON.stringify({ email: targetEmail, password: targetPassword }),
        }
      );
      onLogin(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in. Verify API is running.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <main id="main-content" className="min-h-screen bg-gradient-to-br from-slate-50 via-teal-50/40 to-slate-100 px-4 py-10">
      <div className="mx-auto grid max-w-5xl gap-8 lg:grid-cols-2 lg:items-center">
        <section className="space-y-5">
          <div className="inline-flex items-center gap-2 rounded-full bg-teal-100 px-3 py-1 text-xs font-semibold text-teal-800">
            <Activity className="h-3.5 w-3.5" aria-hidden="true" />
            Project 03 • Synthetic Data Only
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">
            MediCore Hospital &amp; Patient Care Platform
          </h1>
          <p className="text-sm leading-relaxed text-slate-600 sm:text-base">
            Role-based clinical operations with server-enforced RBAC, patient consent controls,
            conflict-free scheduling, FHIR R4 mock interoperability, append-only audit logging,
            and grounded AI assistance with human-in-the-loop approvals.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {DEMO_ACCOUNTS.map((acct) => (
              <button
                key={acct.email}
                type="button"
                onClick={() => {
                  setEmail(acct.email);
                  setPassword('Medicore!2026');
                  void submitLogin(acct.email, 'Medicore!2026');
                }}
                disabled={loading}
                className="flex flex-col items-start rounded-xl border border-slate-200 bg-white p-3 text-left shadow-sm transition hover:border-teal-500 hover:bg-teal-50/30 disabled:opacity-60"
              >
                <span className="text-xs font-semibold uppercase tracking-wide text-teal-700">
                  {acct.label}
                </span>
                <span className="mt-0.5 text-xs text-slate-500">{acct.desc}</span>
              </button>
            ))}
          </div>
          <p className="flex items-center gap-1.5 text-xs text-slate-500">
            <ShieldCheck className="h-4 w-4 text-teal-700" aria-hidden="true" />
            API Endpoint: <code className="rounded bg-slate-200/70 px-1.5 py-0.5">{API_BASE}</code>
          </p>
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-lg sm:p-8">
          <div className="mb-6 flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-600 text-white">
              <Lock className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-slate-900">Sign in to MediCore</h2>
              <p className="text-xs text-slate-500">Demo password for synthetic accounts: <code>Medicore!2026</code></p>
            </div>
          </div>

          <form
            method="POST"
            onSubmit={(e) => {
              e.preventDefault();
              void submitLogin(email, password);
            }}
            className="space-y-4"
            aria-label="Sign in form"
          >
            <div>
              <label htmlFor="login-email" className="mb-1 block text-sm font-medium text-slate-700">
                Work or patient email <span aria-hidden="true" className="text-rose-600">*</span>
              </label>
              <input
                id="login-email"
                name="email"
                type="email"
                required
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900"
              />
            </div>

            <div>
              <label htmlFor="login-password" className="mb-1 block text-sm font-medium text-slate-700">
                Password <span aria-hidden="true" className="text-rose-600">*</span>
              </label>
              <div className="relative flex items-center">
                <input
                  id="login-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 pr-11 text-sm text-slate-900"
                />
                <button
                  type="button"
                  aria-pressed={showPassword}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-500 hover:text-slate-900"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {error && (
              <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-800 disabled:opacity-60"
            >
              {loading ? 'Signing in...' : 'Sign in securely'}
            </button>
          </form>
        </section>
      </div>
    </main>
  );
}
