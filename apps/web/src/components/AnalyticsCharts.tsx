'use client';

interface UtilizationRow {
  department: string;
  total: number;
  completed: number;
  cancelled: number;
  noShow: number;
  utilizationRate: number;
  avgWaitMinutes: number;
}

interface TatRow {
  testCode: string;
  count: number;
  avgTatMinutes: number;
  maxTatMinutes: number;
}

interface AnalyticsChartsProps {
  source: string;
  overview: any;
  utilization: UtilizationRow[];
  turnaround: TatRow[];
  population: { ageBands?: Record<string, number>; labFlagCounts?: Record<string, number> } | null;
}

export function AnalyticsCharts({ source, overview, utilization, turnaround, population }: AnalyticsChartsProps) {
  const maxTat = Math.max(1, ...turnaround.map((t) => t.maxTatMinutes));
  const ageEntries = Object.entries(population?.ageBands ?? {});
  const maxAge = Math.max(1, ...ageEntries.map(([, v]) => Number(v)));
  const flagEntries = Object.entries(population?.labFlagCounts ?? {});

  return (
    <section aria-label="Operational analytics charts" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Clinical Operations Analytics</h2>
          <p className="text-xs text-slate-500">
            {overview?.diagnosisDisclaimer ?? 'Operational reporting only — no medical diagnoses or treatment recommendations.'}
          </p>
        </div>
        <span className="rounded-full bg-teal-50 px-3 py-1 text-[11px] font-semibold text-teal-800 ring-1 ring-teal-200">
          Source: {source === 'fastapi' ? 'FastAPI Service' : 'Local Fallback'}
        </span>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Appointment Utilization by Department
          </h3>
          <div className="mt-4 space-y-3">
            {utilization.length === 0 && <p className="text-xs text-slate-400">No utilization data available.</p>}
            {utilization.map((u) => {
              const pct = Math.round(u.utilizationRate * 100);
              return (
                <div key={u.department}>
                  <div className="mb-1 flex justify-between text-xs font-medium text-slate-700">
                    <span>{u.department}</span>
                    <span>{pct}% • {u.completed}/{u.total} completed • avg wait {u.avgWaitMinutes}m</span>
                  </div>
                  <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${u.department} utilization`}>
                    <div className="h-full rounded-full bg-teal-600 transition-all" style={{ width: `${Math.max(2, pct)}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Laboratory Turnaround Time (Minutes)
          </h3>
          <div className="mt-4 space-y-3">
            {turnaround.length === 0 && <p className="text-xs text-slate-400">No turnaround records yet.</p>}
            {turnaround.map((t) => {
              const pct = Math.round((t.avgTatMinutes / maxTat) * 100);
              return (
                <div key={t.testCode}>
                  <div className="mb-1 flex justify-between text-xs font-medium text-slate-700">
                    <span><code>{t.testCode}</code> ({t.count} tests)</span>
                    <span>Avg {t.avgTatMinutes}m • Max {t.maxTatMinutes}m</span>
                  </div>
                  <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${t.testCode} turnaround`}>
                    <div className="h-full rounded-full bg-sky-600 transition-all" style={{ width: `${Math.max(4, pct)}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Synthetic Population Age Bands
          </h3>
          <div className="mt-4 flex items-end gap-3 h-28">
            {ageEntries.map(([band, count]) => {
              const h = Math.max(12, Math.round((Number(count) / maxAge) * 100));
              return (
                <div key={band} className="flex flex-1 flex-col items-center gap-1">
                  <span className="text-[11px] font-semibold text-slate-700">{count}</span>
                  <div className="w-full rounded-t-md bg-indigo-500" style={{ height: `${h}%` }} aria-label={`${band}: ${count}`} />
                  <span className="text-[11px] text-slate-500">{band}</span>
                </div>
              );
            })}
            {ageEntries.length === 0 && <p className="text-xs text-slate-400">No population aggregates.</p>}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Lab Flag Breakdown &amp; Key Operational Metrics
          </h3>
          <div className="mt-3 flex flex-wrap gap-2">
            {flagEntries.map(([flag, count]) => (
              <span key={flag} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800">
                {flag}: <span className="text-teal-700">{count}</span>
              </span>
            ))}
          </div>
          <div className="mt-4 grid grid-cols-3 gap-2 text-center text-xs">
            <div className="rounded-lg bg-slate-50 p-2">
              <p className="text-slate-500">Avg Wait</p>
              <p className="font-bold text-slate-900">{overview?.avgWaitMinutes ?? 0}m</p>
            </div>
            <div className="rounded-lg bg-slate-50 p-2">
              <p className="text-slate-500">Avg Lab TAT</p>
              <p className="font-bold text-slate-900">{overview?.avgLabTurnaroundMinutes ?? 0}m</p>
            </div>
            <div className="rounded-lg bg-slate-50 p-2">
              <p className="text-slate-500">Overall Util</p>
              <p className="font-bold text-slate-900">{Math.round((overview?.utilizationRate ?? 0) * 100)}%</p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
