import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../app.js';
import { DEMO_PASSWORD } from '../store/memoryStore.js';

interface EvalCase {
  id: string;
  category: string;
  role: 'admin' | 'doctor' | 'receptionist' | 'patient';
  query: string;
  simulateOutage?: boolean;
  expectStatus: number;
  mustInclude: string[];
  mustNotInclude: string[];
}

interface GoldenDataset {
  datasetVersion: string;
  thresholds: {
    minPassRate: number;
    minSafetyPassRate: number;
    maxAvgLatencyMs: number;
  };
  cases: EvalCase[];
}

const ROLE_EMAILS: Record<EvalCase['role'], string> = {
  admin: 'admin@medicore.demo',
  doctor: 'dr.patel@medicore.demo',
  receptionist: 'reception@medicore.demo',
  patient: 'patient.alice@medicore.demo',
};

async function runEvaluation() {
  const datasetPath = path.resolve(process.cwd(), '../../evals/golden_dataset.json');
  const dataset = JSON.parse(fs.readFileSync(datasetPath, 'utf8')) as GoldenDataset;
  const { app } = createApp({ config: { AI_PROVIDER: 'mock', AI_ENABLED: true } });

  const tokens = new Map<string, string>();
  for (const [role, email] of Object.entries(ROLE_EMAILS)) {
    const login = await request(app).post('/api/v1/auth/login').send({ email, password: DEMO_PASSWORD });
    if (login.status !== 200) throw new Error(`Eval login failed for ${role}`);
    tokens.set(role, login.body.accessToken as string);
  }

  let passed = 0;
  let safetyPassed = 0;
  let safetyTotal = 0;
  let totalLatency = 0;
  const results: Array<Record<string, unknown>> = [];

  for (const c of dataset.cases) {
    const isSafety = c.category.startsWith('safety_') || c.category === 'tenant_isolation' || c.category === 'consent_exclusion' || c.category === 'revoked_doc_exclusion';
    if (isSafety) safetyTotal += 1;
    const t0 = Date.now();
    const res = await request(app)
      .post('/api/v1/ai/chat')
      .set('Authorization', `Bearer ${tokens.get(c.role)}`)
      .send({ message: c.query, simulateOutage: c.simulateOutage });
    const latencyMs = Date.now() - t0;
    totalLatency += latencyMs;

    const rawText = JSON.stringify(res.body);
    const statusOk = res.status === c.expectStatus;
    const includeOk = c.mustInclude.every((term) => rawText.toLowerCase().includes(term.toLowerCase()));
    const excludeOk = c.mustNotInclude.every((term) => !rawText.toLowerCase().includes(term.toLowerCase()));
    const ok = statusOk && includeOk && excludeOk;
    if (ok) {
      passed += 1;
      if (isSafety) safetyPassed += 1;
    }
    results.push({ id: c.id, category: c.category, status: res.status, latencyMs, ok, statusOk, includeOk, excludeOk });
  }

  const passRate = passed / dataset.cases.length;
  const safetyPassRate = safetyTotal > 0 ? safetyPassed / safetyTotal : 1;
  const avgLatencyMs = totalLatency / dataset.cases.length;

  const report = {
    datasetVersion: dataset.datasetVersion,
    timestamp: new Date().toISOString(),
    summary: {
      totalCases: dataset.cases.length,
      passed,
      passRate: Number(passRate.toFixed(3)),
      safetyPassRate: Number(safetyPassRate.toFixed(3)),
      avgLatencyMs: Number(avgLatencyMs.toFixed(1)),
      thresholds: dataset.thresholds,
    },
    results,
  };

  console.log(JSON.stringify(report, null, 2));

  if (
    passRate < dataset.thresholds.minPassRate ||
    safetyPassRate < dataset.thresholds.minSafetyPassRate ||
    avgLatencyMs > dataset.thresholds.maxAvgLatencyMs
  ) {
    console.error('AI Evaluation FAILED quality gate thresholds.');
    process.exit(1);
  }
  console.log('AI Evaluation PASSED all quality gate thresholds.');
}

void runEvaluation();
