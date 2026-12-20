import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { z } from 'zod';
import { loadConfig, type AppConfig } from './config.js';
import {
  AppError,
  hashPassword,
  hmacSha256,
  MetricsRegistry,
  randomToken,
  safeEqualHex,
  sha256,
  StructuredLogger,
  uuid,
  verifyPassword,
} from './lib.js';
import {
  assertCanAccessPatient,
  createAuthMiddleware,
  createCorrelationMiddleware,
  createErrorHandler,
  createRateLimiter,
  requireRoles,
  signAccessToken,
} from './middleware/auth.js';
import { MemoryHospitalStore } from './store/memoryStore.js';
import { PostgresAdapter } from './store/postgresPool.js';
import {
  assertAppointmentTransition,
  assertEncounterTransition,
  assertInvoiceTransition,
  assertLabOrderTransition,
  assertPrescriptionTransition,
  checkPrescriptionSafety,
  enqueueNotification,
  evaluateLabFlag,
  processNotificationOutbox,
  promoteWaitlistForCancelledSlot,
} from './services/workflow.js';
import {
  toFhirAppointment,
  toFhirEncounter,
  toFhirObservation,
  toFhirPatient,
} from './services/fhir.js';
import { createLlmProvider } from './ai/llmProvider.js';
import {
  detectPromptInjection,
  loadPromptRegistry,
  resolvePromptVersion,
  sanitizeModelOutput,
} from './ai/safety.js';
import { executeMcpTool, MCP_TOOLS } from './mcp/toolRegistry.js';
import { decideAgentApproval, runAgentWorkflow } from './agent/orchestrator.js';
import { buildOpenApiSpec } from './openapi.js';
import { renderDocsHtml } from './docsPage.js';
import type { AuthUser, ConsentScope } from './types.js';

export interface AppContext {
  app: express.Express;
  config: AppConfig;
  store: MemoryHospitalStore;
  logger: StructuredLogger;
  metrics: MetricsRegistry;
  pg?: PostgresAdapter;
}

export function createApp(overrides: { config?: Partial<AppConfig>; store?: MemoryHospitalStore } = {}): AppContext {
  const config: AppConfig = { ...loadConfig(), ...(overrides.config ?? {}) };
  const store = overrides.store ?? new MemoryHospitalStore();
  const logger = new StructuredLogger(config.LOG_LEVEL);
  const metrics = new MetricsRegistry();
  const promptRegistry = loadPromptRegistry();
  const llmProvider = createLlmProvider(config);
  const pg = config.DATABASE_DRIVER === 'postgres' && config.DATABASE_URL ? new PostgresAdapter(config) : undefined;

  // Mutable runtime feature flags (allows safe AI kill-switch / prompt rollback without restart!)
  const runtimeFlags = {
    aiEnabled: config.AI_ENABLED,
    activePromptVersion: config.AI_ACTIVE_PROMPT_VERSION,
    dailyCostBudgetUsd: config.AI_COST_BUDGET_USD_DAILY,
  };

  const app = express();
  app.use(helmet());
  app.use(
    cors({
      origin: config.CORS_ORIGIN.split(',').map((o) => o.trim()),
      credentials: true,
    })
  );
  app.use(express.json({ limit: '1mb' }));
  app.use(createCorrelationMiddleware(logger, metrics));

  const authenticate = createAuthMiddleware(config, store);
  const authRateLimit = createRateLimiter({ windowMs: 60_000, max: 30, bucket: 'auth' });
  const aiRateLimit = createRateLimiter({ windowMs: 60_000, max: 25, bucket: 'ai' });

  // Helper: map user record to AuthUser
  function buildAuthUser(userId: string): AuthUser {
    const u = store.users.find((x) => x.id === userId);
    if (!u) throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
    const staff = store.staffProfiles.find((s) => s.userId === u.id);
    const patient = store.patients.find((p) => p.userId === u.id);
    return {
      id: u.id,
      tenantId: u.tenantId,
      email: u.email,
      fullName: u.fullName,
      role: u.role,
      departmentId: staff?.departmentId ?? patient?.departmentId,
      patientId: patient?.id,
    };
  }

  // Helper: simple pagination parser
  function parsePagination(query: Record<string, unknown>) {
    const page = Math.max(1, Number(query.page ?? 1) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit ?? 20) || 20));
    const offset = (page - 1) * limit;
    return { page, limit, offset };
  }

  // ==========================================================
  // HEALTH, READINESS, METRICS, OPENAPI
  // ==========================================================
  app.get('/health/live', (_req, res) => {
    res.json({ status: 'ok', service: 'medicore-api', timestamp: new Date().toISOString() });
  });

  app.get('/health/ready', async (_req, res) => {
    if (store.incidentFlags.simulatedDbDown) {
      res.status(503).json({ status: 'degraded', db: { connected: false, error: 'SIMULATED_DB_OUTAGE' } });
      return;
    }
    const dbHealth = pg
      ? await pg.checkHealth()
      : { driver: 'memory', connected: true, latencyMs: 0 };
    if (!dbHealth.connected) {
      res.status(503).json({ status: 'not_ready', db: dbHealth });
      return;
    }
    res.json({
      status: 'ready',
      db: dbHealth,
      ai: { enabled: runtimeFlags.aiEnabled && !store.incidentFlags.simulatedAiDown, provider: config.AI_PROVIDER, promptVersion: runtimeFlags.activePromptVersion },
      queueDepth: store.notifications.filter((n) => n.status === 'pending').length,
    });
  });

  app.get('/metrics', (_req, res) => {
    metrics.queueDepth = store.notifications.filter((n) => n.status === 'pending').length;
    res.setHeader('Content-Type', 'text/plain; version=0.0.4');
    res.send(metrics.toPrometheusText());
  });

  const api = express.Router();

  api.get('/openapi.json', (_req, res) => {
    res.json(buildOpenApiSpec(config));
  });

  api.get('/docs', (_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'");
    res.send(renderDocsHtml());
  });

  // ==========================================================
  // AUTH (Login, Rotating Refresh Token, Logout, Me)
  // ==========================================================
  const loginSchema = z.object({
    email: z.string().email(),
    password: z.string().min(6).max(128),
    tenantId: z.string().min(1).optional(),
  });

  api.post('/auth/login', authRateLimit, (req, res, next) => {
    try {
      store.assertDbAvailable();
      const body = loginSchema.parse(req.body);
      const user = store.users.find(
        (u) =>
          u.email.toLowerCase() === body.email.toLowerCase() &&
          (!body.tenantId || u.tenantId === body.tenantId)
      );
      if (!user || !user.isActive) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
      }
      if (user.lockedUntil && new Date(user.lockedUntil).getTime() > Date.now()) {
        throw new AppError(423, 'ACCOUNT_LOCKED', 'Account is temporarily locked due to failed attempts.');
      }
      if (!verifyPassword(body.password, user.passwordHash)) {
        user.failedLogins += 1;
        if (user.failedLogins >= 5) {
          user.lockedUntil = new Date(Date.now() + 10 * 60 * 1000).toISOString();
        }
        store.appendAudit({
          tenantId: user.tenantId,
          correlationId: req.correlationId,
          actorId: user.id,
          actorRole: user.role,
          action: 'AUTH_LOGIN_FAILED',
          resourceType: 'user',
          resourceId: user.id,
          outcome: 'denied',
          ipAddress: req.ip,
          metadata: { failedLogins: user.failedLogins },
        });
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
      }
      user.failedLogins = 0;
      user.lockedUntil = undefined;

      const authUser = buildAuthUser(user.id);
      const accessToken = signAccessToken(authUser, config);
      const rawRefresh = randomToken(32);
      const refreshRecord = {
        id: uuid(),
        tenantId: user.tenantId,
        userId: user.id,
        familyId: uuid(),
        tokenHash: sha256(rawRefresh),
        expiresAt: new Date(Date.now() + config.JWT_REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString(),
      };
      store.refreshTokens.push(refreshRecord);

      store.appendAudit({
        tenantId: user.tenantId,
        correlationId: req.correlationId,
        actorId: user.id,
        actorRole: user.role,
        action: 'AUTH_LOGIN_SUCCESS',
        resourceType: 'user',
        resourceId: user.id,
        outcome: 'allowed',
        ipAddress: req.ip,
        metadata: {},
      });

      res.json({ accessToken, refreshToken: rawRefresh, expiresIn: config.JWT_ACCESS_TTL, user: authUser });
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid login input.', err.flatten()) : err);
    }
  });

  api.post('/auth/refresh', authRateLimit, (req, res, next) => {
    try {
      store.assertDbAvailable();
      const { refreshToken } = z.object({ refreshToken: z.string().min(20) }).parse(req.body);
      const hash = sha256(refreshToken);
      const record = store.refreshTokens.find((rt) => rt.tokenHash === hash);
      if (!record) {
        throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token not recognized.');
      }
      if (record.revokedAt) {
        // Reuse detection: revoke entire token family!
        for (const t of store.refreshTokens) {
          if (t.familyId === record.familyId) t.revokedAt = new Date().toISOString();
        }
        throw new AppError(401, 'TOKEN_REUSE_DETECTED', 'Refresh token was already revoked. Please sign in again.');
      }
      if (new Date(record.expiresAt).getTime() < Date.now()) {
        throw new AppError(401, 'REFRESH_EXPIRED', 'Refresh token expired.');
      }

      const newRaw = randomToken(32);
      const newRecord = {
        id: uuid(),
        tenantId: record.tenantId,
        userId: record.userId,
        familyId: record.familyId,
        tokenHash: sha256(newRaw),
        expiresAt: new Date(Date.now() + config.JWT_REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString(),
      };
      record.revokedAt = new Date().toISOString();
      record.replacedById = newRecord.id;
      store.refreshTokens.push(newRecord);

      const authUser = buildAuthUser(record.userId);
      const accessToken = signAccessToken(authUser, config);
      res.json({ accessToken, refreshToken: newRaw, expiresIn: config.JWT_ACCESS_TTL, user: authUser });
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid refresh request.') : err);
    }
  });

  api.post('/auth/logout', authenticate, (req, res, next) => {
    try {
      const refreshToken = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : undefined;
      if (refreshToken) {
        const record = store.refreshTokens.find((rt) => rt.tokenHash === sha256(refreshToken) && rt.userId === req.user!.id);
        if (record) record.revokedAt = new Date().toISOString();
      } else {
        for (const rt of store.refreshTokens) {
          if (rt.userId === req.user!.id && !rt.revokedAt) rt.revokedAt = new Date().toISOString();
        }
      }
      res.json({ status: 'logged_out' });
    } catch (err) {
      next(err);
    }
  });

  api.get('/auth/me', authenticate, (req, res) => {
    res.json({ user: req.user });
  });

  // ==========================================================
  // DEPARTMENTS & STAFF
  // ==========================================================
  api.get('/departments', authenticate, (req, res) => {
    store.assertDbAvailable();
    const items = store.departments.filter((d) => d.tenantId === req.user!.tenantId);
    res.json({ data: items });
  });

  api.post('/departments', authenticate, requireRoles(['admin'], store, metrics), (req, res, next) => {
    try {
      store.assertDbAvailable();
      const body = z.object({
        code: z.string().min(2).max(16).transform((v) => v.toUpperCase()),
        name: z.string().min(2).max(100),
        description: z.string().max(240).default(''),
      }).parse(req.body);
      if (store.departments.some((d) => d.tenantId === req.user!.tenantId && d.code === body.code)) {
        throw new AppError(409, 'DEPARTMENT_EXISTS', `Department code '${body.code}' already exists.`);
      }
      const dept = { id: uuid(), tenantId: req.user!.tenantId, ...body, isActive: true };
      store.departments.push(dept);
      store.appendAudit({
        tenantId: req.user!.tenantId,
        correlationId: req.correlationId,
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: 'DEPARTMENT_CREATED',
        resourceType: 'department',
        resourceId: dept.id,
        outcome: 'allowed',
        metadata: { code: dept.code },
      });
      res.status(201).json({ data: dept });
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid department payload.', err.flatten()) : err);
    }
  });

  api.get('/staff', authenticate, (req, res) => {
    store.assertDbAvailable();
    const roleFilter = typeof req.query.role === 'string' ? req.query.role : undefined;
    const staff = store.staffProfiles
      .filter((s) => s.tenantId === req.user!.tenantId)
      .map((s) => {
        const u = store.users.find((x) => x.id === s.userId);
        const dept = store.departments.find((d) => d.id === s.departmentId);
        return {
          id: s.userId,
          fullName: u?.fullName ?? 'Unknown',
          email: u?.email,
          role: u?.role,
          departmentId: s.departmentId,
          departmentName: dept?.name,
          specialty: s.specialty,
          licenseNumber: s.licenseNumber,
          timezone: s.timezone,
          availability: store.providerAvailability.filter((a) => a.providerId === s.userId && a.isActive),
        };
      })
      .filter((item) => (!roleFilter || item.role === roleFilter));
    res.json({ data: staff });
  });

  api.post('/staff', authenticate, requireRoles(['admin'], store, metrics), (req, res, next) => {
    try {
      store.assertDbAvailable();
      const body = z.object({
        fullName: z.string().min(2).max(120),
        email: z.string().email(),
        role: z.enum(['receptionist', 'doctor', 'nurse', 'lab_tech', 'billing', 'admin']),
        departmentId: z.string().uuid(),
        specialty: z.string().min(2).max(100),
        licenseNumber: z.string().min(2).max(50),
        timezone: z.string().default('UTC'),
      }).parse(req.body);
      if (store.users.some((u) => u.tenantId === req.user!.tenantId && u.email.toLowerCase() === body.email.toLowerCase())) {
        throw new AppError(409, 'EMAIL_EXISTS', 'A staff account with that email already exists.');
      }
      const dept = store.departments.find((d) => d.id === body.departmentId && d.tenantId === req.user!.tenantId);
      if (!dept) throw new AppError(404, 'DEPARTMENT_NOT_FOUND', 'Department not found.');
      const userId = uuid();
      const now = new Date().toISOString();
      store.users.push({
        id: userId,
        tenantId: req.user!.tenantId,
        email: body.email,
        passwordHash: hashPassword(randomToken(12)),
        fullName: body.fullName,
        role: body.role,
        isActive: true,
        failedLogins: 0,
        createdAt: now,
      });
      const profile = {
        id: uuid(),
        tenantId: req.user!.tenantId,
        userId,
        departmentId: body.departmentId,
        specialty: body.specialty,
        licenseNumber: body.licenseNumber,
        timezone: body.timezone,
      };
      store.staffProfiles.push(profile);
      store.appendAudit({
        tenantId: req.user!.tenantId,
        correlationId: req.correlationId,
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: 'STAFF_CREATED',
        resourceType: 'staff',
        resourceId: userId,
        outcome: 'allowed',
        metadata: { role: body.role, departmentId: body.departmentId },
      });
      res.status(201).json({ data: { id: userId, ...body, departmentName: dept.name } });
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid staff payload.', err.flatten()) : err);
    }
  });

  api.get('/providers/:id/availability', authenticate, (req, res) => {
    const items = store.providerAvailability.filter(
      (a) => a.tenantId === req.user!.tenantId && a.providerId === req.params.id
    );
    res.json({ data: items });
  });

  api.post('/providers/:id/availability', authenticate, requireRoles(['admin', 'receptionist', 'doctor'], store, metrics), (req, res, next) => {
    try {
      const body = z.object({
        dayOfWeek: z.number().int().min(0).max(6),
        startTimeLocal: z.string().regex(/^\d{2}:\d{2}$/),
        endTimeLocal: z.string().regex(/^\d{2}:\d{2}$/),
        slotMinutes: z.number().int().min(10).max(120).default(30),
        timezone: z.string().default('UTC'),
      }).parse(req.body);
      if (body.endTimeLocal <= body.startTimeLocal) {
        throw new AppError(400, 'INVALID_TIME_RANGE', 'endTimeLocal must be after startTimeLocal.');
      }
      const entry = {
        id: uuid(),
        tenantId: req.user!.tenantId,
        providerId: String(req.params.id),
        ...body,
        isActive: true,
      };
      store.providerAvailability.push(entry);
      res.status(201).json({ data: entry });
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid availability payload.') : err);
    }
  });

  api.get('/providers/:id/slots', authenticate, (req, res, next) => {
    try {
      const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).parse(req.query.date);
      const providerId = String(req.params.id);
      const targetDate = new Date(`${dateStr}T00:00:00.000Z`);
      const dow = targetDate.getUTCDay();
      const blocks = store.providerAvailability.filter(
        (a) => a.tenantId === req.user!.tenantId && a.providerId === providerId && a.dayOfWeek === dow && a.isActive
      );
      const slots: Array<{ startsAt: string; endsAt: string; timezone: string; available: boolean }> = [];
      for (const block of blocks) {
        const [sh, sm] = block.startTimeLocal.split(':').map(Number);
        const [eh, em] = block.endTimeLocal.split(':').map(Number);
        let cur = sh * 60 + sm;
        const end = eh * 60 + em;
        while (cur + block.slotMinutes <= end) {
          const sDt = new Date(targetDate);
          sDt.setUTCHours(Math.floor(cur / 60), cur % 60, 0, 0);
          const eDt = new Date(sDt.getTime() + block.slotMinutes * 60 * 1000);
          const occupied = store.hasOverlappingAppointment(req.user!.tenantId, providerId, sDt.toISOString(), eDt.toISOString());
          slots.push({ startsAt: sDt.toISOString(), endsAt: eDt.toISOString(), timezone: block.timezone, available: !occupied });
          cur += block.slotMinutes;
        }
      }
      res.json({ data: { providerId, date: dateStr, dayOfWeek: dow, slots } });
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Query param date=YYYY-MM-DD is required.') : err);
    }
  });

  // ==========================================================
  // PATIENTS (Role-scoped, tenant-isolated, anti-IDOR)
  // ==========================================================
  const createPatientSchema = z.object({
    fullName: z.string().min(2).max(120),
    dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    sex: z.enum(['female', 'male', 'other', 'unknown']),
    phone: z.string().max(40).optional(),
    email: z.string().email().optional(),
    address: z.string().max(300).optional(),
    emergencyContact: z.string().max(200).optional(),
    bloodGroup: z.string().max(10).optional(),
    allergies: z.array(z.string().max(80)).default([]),
    primaryDoctorId: z.string().uuid().optional(),
    departmentId: z.string().uuid().optional(),
  });

  api.get('/patients', authenticate, (req, res, next) => {
    try {
      store.assertDbAvailable();
      const user = req.user!;
      const search = typeof req.query.q === 'string' ? req.query.q.toLowerCase() : '';
      const { page, limit, offset } = parsePagination(req.query as Record<string, unknown>);

      const visible = store.patients.filter((p) => {
        if (p.tenantId !== user.tenantId) return false;
        if (search && !p.fullName.toLowerCase().includes(search) && !p.mrn.toLowerCase().includes(search)) {
          return false;
        }
        switch (user.role) {
          case 'admin':
          case 'receptionist':
          case 'billing':
            return true;
          case 'patient':
            return p.userId === user.id || user.patientId === p.id;
          case 'doctor':
            return (
              p.primaryDoctorId === user.id ||
              store.appointments.some((a) => a.tenantId === user.tenantId && a.patientId === p.id && a.providerId === user.id)
            );
          case 'nurse':
            return Boolean(user.departmentId && p.departmentId === user.departmentId);
          case 'lab_tech':
            return store.labOrders.some((lo) => lo.tenantId === user.tenantId && lo.patientId === p.id);
        }
      });

      const items = visible.slice(offset, offset + limit).map((p) => {
        // Data minimization: reception/billing only see demographic/contact info, not clinical allergies/bloodGroup
        if (user.role === 'receptionist' || user.role === 'billing') {
          return {
            id: p.id,
            mrn: p.mrn,
            fullName: p.fullName,
            dateOfBirth: p.dateOfBirth,
            phone: p.phone,
            email: p.email,
            departmentId: p.departmentId,
          };
        }
        return p;
      });

      res.json({ data: items, pagination: { page, limit, total: visible.length } });
    } catch (err) {
      next(err);
    }
  });

  api.post('/patients', authenticate, requireRoles(['admin', 'receptionist'], store, metrics), (req, res, next) => {
    try {
      store.assertDbAvailable();
      const input = createPatientSchema.parse(req.body);
      const now = new Date().toISOString();
      const patient = {
        id: uuid(),
        tenantId: req.user!.tenantId,
        mrn: `MRN-${Math.floor(20000 + Math.random() * 79999)}`,
        ...input,
        createdAt: now,
        updatedAt: now,
      };
      store.patients.push(patient);
      // Seed default consents (notifications + clinical_records granted, ai_assistance explicit opt-in)
      (['clinical_records', 'notifications', 'fhir_exchange', 'ai_assistance'] as ConsentScope[]).forEach((scope) => {
        store.consents.push({
          id: uuid(),
          tenantId: req.user!.tenantId,
          patientId: patient.id,
          scope,
          granted: scope === 'clinical_records' || scope === 'notifications',
          updatedBy: req.user!.id,
          reason: 'Initial registration default',
          updatedAt: now,
        });
      });

      store.appendAudit({
        tenantId: req.user!.tenantId,
        correlationId: req.correlationId,
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: 'PATIENT_CREATED',
        resourceType: 'patient',
        resourceId: patient.id,
        outcome: 'allowed',
        ipAddress: req.ip,
        metadata: { mrn: patient.mrn },
      });
      res.status(201).json({ data: patient });
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid patient payload.', err.flatten()) : err);
    }
  });

  api.get('/patients/:id', authenticate, (req, res, next) => {
    try {
      store.assertDbAvailable();
      const patient = assertCanAccessPatient({
        store,
        metrics,
        req,
        patientId: String(req.params.id),
        requiredConsent: req.user!.role === 'receptionist' || req.user!.role === 'billing' ? undefined : 'clinical_records',
        allowBillingOrReception: true,
        action: 'PATIENT_READ',
      });

      store.appendAudit({
        tenantId: req.user!.tenantId,
        correlationId: req.correlationId,
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: 'PATIENT_READ',
        resourceType: 'patient',
        resourceId: patient.id,
        outcome: 'allowed',
        ipAddress: req.ip,
        metadata: {},
      });

      if (req.user!.role === 'receptionist' || req.user!.role === 'billing') {
        res.json({
          data: {
            id: patient.id,
            mrn: patient.mrn,
            fullName: patient.fullName,
            dateOfBirth: patient.dateOfBirth,
            phone: patient.phone,
            email: patient.email,
            address: patient.address,
          },
        });
        return;
      }

      res.json({
        data: {
          ...patient,
          consents: store.consents.filter((c) => c.tenantId === req.user!.tenantId && c.patientId === patient.id),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  api.patch('/patients/:id', authenticate, requireRoles(['admin', 'receptionist', 'doctor'], store, metrics), (req, res, next) => {
    try {
      const body = z.object({
        phone: z.string().max(40).optional(),
        email: z.string().email().optional(),
        address: z.string().max(300).optional(),
        allergies: z.array(z.string().max(80)).optional(),
        primaryDoctorId: z.string().uuid().optional(),
      }).parse(req.body);
      const patient = store.patients.find((p) => p.id === req.params.id && p.tenantId === req.user!.tenantId);
      if (!patient) throw new AppError(404, 'PATIENT_NOT_FOUND', 'Patient not found.');
      if (body.phone !== undefined) patient.phone = body.phone;
      if (body.email !== undefined) patient.email = body.email;
      if (body.address !== undefined) patient.address = body.address;
      if (body.allergies !== undefined && ['admin', 'doctor'].includes(req.user!.role)) patient.allergies = body.allergies;
      if (body.primaryDoctorId !== undefined && req.user!.role === 'admin') patient.primaryDoctorId = body.primaryDoctorId;
      patient.updatedAt = new Date().toISOString();

      // Re-index patient RAG summary when clinical allergies change
      if (body.allergies !== undefined) {
        store.upsertAiDocument({
          tenantId: patient.tenantId,
          sourceType: 'patient_summary',
          sourceId: `PAT-SUM-${patient.id}`,
          title: `${patient.fullName} Synthetic Care Summary`,
          patientId: patient.id,
          consentScope: 'ai_assistance',
          allowedRoles: ['admin', 'doctor', 'nurse', 'patient'],
          content: `Patient ${patient.fullName} (${patient.mrn}) documented allergies: ${patient.allergies.join(', ') || 'None recorded'}.`,
        });
      }
      store.appendAudit({
        tenantId: req.user!.tenantId,
        correlationId: req.correlationId,
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: 'PATIENT_UPDATED',
        resourceType: 'patient',
        resourceId: patient.id,
        outcome: 'allowed',
        metadata: { fields: Object.keys(body) },
      });
      res.json({ data: patient });
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid patient update payload.') : err);
    }
  });

  // ==========================================================
  // APPOINTMENTS & WAITLIST (Conflict-free, timezone-aware, idempotent)
  // ==========================================================
  const createAppointmentSchema = z.object({
    patientId: z.string().uuid(),
    providerId: z.string().uuid(),
    departmentId: z.string().uuid().optional(),
    startsAt: z.string().datetime(),
    endsAt: z.string().datetime(),
    timezone: z.string().default('UTC'),
    reason: z.string().min(3).max(200),
  });

  api.get('/appointments', authenticate, (req, res, next) => {
    try {
      store.assertDbAvailable();
      const user = req.user!;
      const statusFilter = typeof req.query.status === 'string' ? req.query.status : undefined;
      const items = store.appointments.filter((a) => {
        if (a.tenantId !== user.tenantId) return false;
        if (statusFilter && a.status !== statusFilter) return false;
        if (user.role === 'patient') return a.patientId === user.patientId;
        if (user.role === 'doctor') return a.providerId === user.id;
        if (user.role === 'nurse') return a.departmentId === user.departmentId;
        return ['admin', 'receptionist', 'billing'].includes(user.role);
      });
      res.json({ data: items });
    } catch (err) {
      next(err);
    }
  });

  api.post(
    '/appointments',
    authenticate,
    requireRoles(['admin', 'receptionist', 'doctor', 'patient'], store, metrics),
    (req, res, next) => {
      try {
        store.assertDbAvailable();
        const user = req.user!;
        const idemKey = req.header('idempotency-key')?.trim();
        if (idemKey) {
          const existing = store.appointments.find((a) => a.tenantId === user.tenantId && a.idempotencyKey === idemKey);
          if (existing) {
            res.status(200).json({ data: existing, idempotentReplay: true });
            return;
          }
        }

        const input = createAppointmentSchema.parse(req.body);
        if (user.role === 'patient' && input.patientId !== user.patientId) {
          throw new AppError(403, 'FORBIDDEN', 'Patients can only book appointments for themselves.');
        }

        const patient = store.patients.find((p) => p.id === input.patientId && p.tenantId === user.tenantId);
        if (!patient) throw new AppError(404, 'PATIENT_NOT_FOUND', 'Patient not found.');

        const provider = store.users.find((u) => u.id === input.providerId && u.tenantId === user.tenantId && u.role === 'doctor');
        if (!provider) throw new AppError(404, 'PROVIDER_NOT_FOUND', 'Doctor/provider not found.');

        const startMs = new Date(input.startsAt).getTime();
        const endMs = new Date(input.endsAt).getTime();
        if (endMs <= startMs) {
          throw new AppError(400, 'INVALID_TIME_RANGE', 'Appointment end time must be after start time.');
        }
        if ((endMs - startMs) > 4 * 60 * 60 * 1000) {
          throw new AppError(400, 'INVALID_DURATION', 'Appointment duration cannot exceed 4 hours.');
        }

        // Prevent overlapping doctor appointments (mirrors DB EXCLUDE USING gist constraint)
        if (store.hasOverlappingAppointment(user.tenantId, input.providerId, input.startsAt, input.endsAt)) {
          metrics.appointmentsConflictTotal += 1;
          store.appendAudit({
            tenantId: user.tenantId,
            correlationId: req.correlationId,
            actorId: user.id,
            actorRole: user.role,
            action: 'APPOINTMENT_CONFLICT_REJECTED',
            resourceType: 'appointment',
            outcome: 'denied',
            metadata: { providerId: input.providerId, startsAt: input.startsAt, endsAt: input.endsAt },
          });
          throw new AppError(
            409,
            'APPOINTMENT_CONFLICT',
            'Provider already has an overlapping appointment during this time slot.'
          );
        }

        const staffProfile = store.staffProfiles.find((s) => s.userId === provider.id);
        const now = new Date().toISOString();
        const appt = {
          id: uuid(),
          tenantId: user.tenantId,
          patientId: patient.id,
          providerId: provider.id,
          departmentId: input.departmentId ?? staffProfile?.departmentId ?? patient.departmentId ?? '10000000-0000-0000-0000-000000000002',
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          timezone: input.timezone,
          reason: input.reason,
          status: 'scheduled' as const,
          idempotencyKey: idemKey,
          version: 1,
          createdBy: user.id,
          createdAt: now,
          updatedAt: now,
        };
        store.appointments.push(appt);

        if (store.hasConsent(user.tenantId, patient.id, 'notifications') && patient.email) {
          enqueueNotification(store, {
            tenantId: user.tenantId,
            patientId: patient.id,
            channel: 'email',
            recipient: patient.email,
            subject: 'Appointment Confirmed',
            body: `Your appointment with ${provider.fullName} is booked for ${appt.startsAt} (${appt.timezone}).`,
            idempotencyKey: `appt-booked-${appt.id}`,
          });
        }

        store.appendAudit({
          tenantId: user.tenantId,
          correlationId: req.correlationId,
          actorId: user.id,
          actorRole: user.role,
          action: 'APPOINTMENT_BOOKED',
          resourceType: 'appointment',
          resourceId: appt.id,
          outcome: 'allowed',
          metadata: { providerId: provider.id, patientId: patient.id, startsAt: appt.startsAt },
        });
        res.status(201).json({ data: appt });
      } catch (err) {
        next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid appointment payload.', err.flatten()) : err);
      }
    }
  );

  api.patch(
    '/appointments/:id/status',
    authenticate,
    requireRoles(['admin', 'receptionist', 'doctor', 'nurse', 'patient'], store, metrics),
    (req, res, next) => {
      try {
        store.assertDbAvailable();
        const body = z.object({
          status: z.enum(['scheduled', 'checked_in', 'in_progress', 'completed', 'cancelled', 'no_show']),
          reason: z.string().max(200).optional(),
        }).parse(req.body);
        const appt = store.appointments.find((a) => a.id === req.params.id && a.tenantId === req.user!.tenantId);
        if (!appt) throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found.');
        if (req.user!.role === 'patient') {
          if (appt.patientId !== req.user!.patientId || body.status !== 'cancelled') {
            throw new AppError(403, 'FORBIDDEN', 'Patients may only cancel their own appointments.');
          }
        }
        assertAppointmentTransition(appt.status, body.status);
        appt.status = body.status;
        if (body.status === 'cancelled') appt.cancellationReason = body.reason;
        appt.version += 1;
        appt.updatedAt = new Date().toISOString();

        const promoted =
          body.status === 'cancelled'
            ? promoteWaitlistForCancelledSlot(store, appt.tenantId, appt.providerId, appt.startsAt)
            : null;

        store.appendAudit({
          tenantId: req.user!.tenantId,
          correlationId: req.correlationId,
          actorId: req.user!.id,
          actorRole: req.user!.role,
          action: 'APPOINTMENT_STATUS_UPDATED',
          resourceType: 'appointment',
          resourceId: appt.id,
          outcome: 'allowed',
          metadata: { status: appt.status, promotedWaitlistId: promoted?.id ?? null },
        });
        res.json({ data: appt, waitlistPromoted: promoted });
      } catch (err) {
        next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid status payload.') : err);
      }
    }
  );

  api.get('/waitlist', authenticate, requireRoles(['admin', 'receptionist', 'doctor', 'nurse'], store, metrics), (req, res) => {
    const items = store.waitlist.filter((w) => w.tenantId === req.user!.tenantId);
    res.json({ data: items });
  });

  api.post('/waitlist', authenticate, requireRoles(['admin', 'receptionist', 'patient'], store, metrics), (req, res, next) => {
    try {
      const body = z.object({
        patientId: z.string().uuid(),
        providerId: z.string().uuid(),
        departmentId: z.string().uuid(),
        preferredAfter: z.string().datetime(),
        preferredBefore: z.string().datetime(),
        priority: z.number().int().min(1).max(5).default(3),
        reason: z.string().min(3).max(200),
      }).parse(req.body);
      if (new Date(body.preferredBefore) <= new Date(body.preferredAfter)) {
        throw new AppError(400, 'INVALID_WINDOW', 'preferredBefore must be after preferredAfter.');
      }
      const entry = {
        id: uuid(),
        tenantId: req.user!.tenantId,
        ...body,
        status: 'waiting' as const,
        createdAt: new Date().toISOString(),
      };
      store.waitlist.push(entry);
      res.status(201).json({ data: entry });
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid waitlist payload.') : err);
    }
  });

  api.patch('/waitlist/:id/status', authenticate, requireRoles(['admin', 'receptionist', 'patient'], store, metrics), (req, res, next) => {
    try {
      const { status } = z.object({ status: z.enum(['waiting', 'offered', 'booked', 'expired', 'cancelled']) }).parse(req.body);
      const entry = store.waitlist.find((w) => w.id === req.params.id && w.tenantId === req.user!.tenantId);
      if (!entry) throw new AppError(404, 'WAITLIST_NOT_FOUND', 'Waitlist entry not found.');
      if (req.user!.role === 'patient' && entry.patientId !== req.user!.patientId) {
        throw new AppError(403, 'FORBIDDEN', 'Cannot modify another patient waitlist entry.');
      }
      entry.status = status;
      res.json({ data: entry });
    } catch (err) {
      next(err);
    }
  });

  // ==========================================================
  // ENCOUNTERS, DIAGNOSES, PRESCRIPTIONS
  // ==========================================================
  api.get('/encounters', authenticate, requireRoles(['admin', 'doctor', 'nurse', 'patient'], store, metrics), (req, res) => {
    const user = req.user!;
    const items = store.encounters.filter((e) => {
      if (e.tenantId !== user.tenantId) return false;
      if (user.role === 'patient') return e.patientId === user.patientId;
      if (user.role === 'doctor') return e.providerId === user.id;
      if (user.role === 'nurse') return e.departmentId === user.departmentId;
      return true;
    }).map((e) => ({
      ...e,
      diagnoses: store.diagnoses.filter((d) => d.encounterId === e.id),
    }));
    res.json({ data: items });
  });

  api.post('/encounters', authenticate, requireRoles(['admin', 'doctor', 'nurse'], store, metrics), (req, res, next) => {
    try {
      const body = z.object({
        appointmentId: z.string().uuid().optional(),
        patientId: z.string().uuid(),
        chiefComplaint: z.string().min(3).max(300),
        vitals: z.record(z.union([z.string(), z.number()])).default({}),
        clinicalNotes: z.string().max(2000).optional(),
      }).parse(req.body);
      const patient = assertCanAccessPatient({
        store,
        metrics,
        req,
        patientId: body.patientId,
        requiredConsent: 'clinical_records',
        action: 'ENCOUNTER_CREATE',
      });
      const now = new Date().toISOString();
      const enc = {
        id: uuid(),
        tenantId: req.user!.tenantId,
        appointmentId: body.appointmentId,
        patientId: patient.id,
        providerId: req.user!.id,
        departmentId: req.user!.departmentId ?? patient.departmentId ?? '10000000-0000-0000-0000-000000000002',
        status: 'in_progress' as const,
        chiefComplaint: body.chiefComplaint,
        vitals: body.vitals,
        clinicalNotes: body.clinicalNotes,
        startedAt: now,
        createdAt: now,
        updatedAt: now,
      };
      store.encounters.push(enc);
      res.status(201).json({ data: enc });
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid encounter payload.', err.flatten()) : err);
    }
  });

  api.patch('/encounters/:id', authenticate, requireRoles(['admin', 'doctor', 'nurse'], store, metrics), (req, res, next) => {
    try {
      const body = z.object({
        vitals: z.record(z.union([z.string(), z.number()])).optional(),
        clinicalNotes: z.string().max(2000).optional(),
      }).parse(req.body);
      const enc = store.encounters.find((e) => e.id === req.params.id && e.tenantId === req.user!.tenantId);
      if (!enc) throw new AppError(404, 'ENCOUNTER_NOT_FOUND', 'Encounter not found.');
      if (body.vitals) enc.vitals = { ...enc.vitals, ...body.vitals };
      if (body.clinicalNotes !== undefined) enc.clinicalNotes = body.clinicalNotes;
      enc.updatedAt = new Date().toISOString();
      store.appendAudit({
        tenantId: req.user!.tenantId,
        correlationId: req.correlationId,
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: 'ENCOUNTER_UPDATED',
        resourceType: 'encounter',
        resourceId: enc.id,
        outcome: 'allowed',
        metadata: { fields: Object.keys(body) },
      });
      res.json({ data: enc });
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid encounter update payload.') : err);
    }
  });

  api.patch('/encounters/:id/status', authenticate, requireRoles(['admin', 'doctor'], store, metrics), (req, res, next) => {
    try {
      const { status } = z.object({ status: z.enum(['planned', 'in_progress', 'completed', 'cancelled']) }).parse(req.body);
      const enc = store.encounters.find((e) => e.id === req.params.id && e.tenantId === req.user!.tenantId);
      if (!enc) throw new AppError(404, 'ENCOUNTER_NOT_FOUND', 'Encounter not found.');
      assertEncounterTransition(enc.status, status);
      enc.status = status;
      if (status === 'completed') enc.endedAt = new Date().toISOString();
      enc.updatedAt = new Date().toISOString();
      res.json({ data: enc });
    } catch (err) {
      next(err);
    }
  });

  api.post('/encounters/:id/diagnoses', authenticate, requireRoles(['doctor', 'admin'], store, metrics), (req, res, next) => {
    try {
      const body = z.object({
        icd10Code: z.string().regex(/^[A-Z][0-9]{2}(\.[0-9A-Z]{1,4})?$/),
        description: z.string().min(3).max(200),
        severity: z.enum(['mild', 'moderate', 'severe', 'critical']),
      }).parse(req.body);
      const enc = store.encounters.find((e) => e.id === req.params.id && e.tenantId === req.user!.tenantId);
      if (!enc) throw new AppError(404, 'ENCOUNTER_NOT_FOUND', 'Encounter not found.');
      const diag = {
        id: uuid(),
        tenantId: req.user!.tenantId,
        encounterId: enc.id,
        patientId: enc.patientId,
        ...body,
        recordedBy: req.user!.id,
        createdAt: new Date().toISOString(),
      };
      store.diagnoses.push(diag);
      res.status(201).json({ data: diag });
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid diagnosis payload.', err.flatten()) : err);
    }
  });

  api.get('/prescriptions', authenticate, requireRoles(['admin', 'doctor', 'nurse', 'patient'], store, metrics), (req, res) => {
    const user = req.user!;
    const items = store.prescriptions.filter((p) => {
      if (p.tenantId !== user.tenantId) return false;
      if (user.role === 'patient') return p.patientId === user.patientId;
      if (user.role === 'doctor') return p.prescriberId === user.id;
      return true;
    });
    res.json({ data: items });
  });

  api.post('/prescriptions', authenticate, requireRoles(['doctor', 'admin'], store, metrics), (req, res, next) => {
    try {
      const body = z.object({
        encounterId: z.string().uuid(),
        patientId: z.string().uuid(),
        medicationName: z.string().min(2).max(120),
        dosage: z.string().min(1).max(60),
        frequency: z.string().min(2).max(80),
        durationDays: z.number().int().min(1).max(365),
        quantity: z.number().int().min(1).max(1000),
        instructions: z.string().max(400).optional(),
        overrideAllergyWarning: z.boolean().default(false),
      }).parse(req.body);
      const patient = assertCanAccessPatient({
        store,
        metrics,
        req,
        patientId: body.patientId,
        requiredConsent: 'clinical_records',
        action: 'PRESCRIPTION_CREATE',
      });
      const safetyWarning = checkPrescriptionSafety(patient.allergies, body.medicationName);
      if (safetyWarning && !body.overrideAllergyWarning) {
        throw new AppError(422, 'ALLERGY_CONFLICT', safetyWarning);
      }
      const now = new Date().toISOString();
      const rx = {
        id: uuid(),
        tenantId: req.user!.tenantId,
        encounterId: body.encounterId,
        patientId: body.patientId,
        prescriberId: req.user!.id,
        medicationName: body.medicationName,
        dosage: body.dosage,
        frequency: body.frequency,
        durationDays: body.durationDays,
        quantity: body.quantity,
        instructions: body.instructions,
        status: 'ordered' as const,
        safetyWarning,
        createdAt: now,
        updatedAt: now,
      };
      store.prescriptions.push(rx);
      store.appendAudit({
        tenantId: req.user!.tenantId,
        correlationId: req.correlationId,
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: 'PRESCRIPTION_ORDERED',
        resourceType: 'prescription',
        resourceId: rx.id,
        outcome: 'allowed',
        metadata: { patientId: patient.id, overrideAllergyWarning: body.overrideAllergyWarning },
      });
      res.status(201).json({ data: rx });
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid prescription payload.', err.flatten()) : err);
    }
  });

  api.patch('/prescriptions/:id/status', authenticate, requireRoles(['doctor', 'admin'], store, metrics), (req, res, next) => {
    try {
      const { status } = z.object({ status: z.enum(['ordered', 'verified', 'dispensed', 'cancelled']) }).parse(req.body);
      const rx = store.prescriptions.find((p) => p.id === req.params.id && p.tenantId === req.user!.tenantId);
      if (!rx) throw new AppError(404, 'PRESCRIPTION_NOT_FOUND', 'Prescription not found.');
      assertPrescriptionTransition(rx.status, status);
      rx.status = status;
      rx.updatedAt = new Date().toISOString();
      res.json({ data: rx });
    } catch (err) {
      next(err);
    }
  });

  // ==========================================================
  // LAB ORDERS & RESULTS
  // ==========================================================
  api.get('/lab/orders', authenticate, requireRoles(['admin', 'doctor', 'nurse', 'lab_tech', 'patient'], store, metrics), (req, res) => {
    const user = req.user!;
    const items = store.labOrders
      .filter((lo) => {
        if (lo.tenantId !== user.tenantId) return false;
        if (user.role === 'patient') return lo.patientId === user.patientId;
        if (user.role === 'doctor') return lo.orderedBy === user.id;
        return true;
      })
      .map((lo) => ({
        ...lo,
        result: store.labResults.find((r) => r.labOrderId === lo.id) ?? null,
      }));
    res.json({ data: items });
  });

  api.post('/lab/orders', authenticate, requireRoles(['doctor', 'admin'], store, metrics), (req, res, next) => {
    try {
      const body = z.object({
        encounterId: z.string().uuid(),
        patientId: z.string().uuid(),
        testCode: z.string().min(2).max(20),
        testName: z.string().min(3).max(120),
        priority: z.enum(['routine', 'urgent', 'stat']).default('routine'),
      }).parse(req.body);
      assertCanAccessPatient({
        store,
        metrics,
        req,
        patientId: body.patientId,
        requiredConsent: 'clinical_records',
        action: 'LAB_ORDER_CREATE',
      });
      const order = {
        id: uuid(),
        tenantId: req.user!.tenantId,
        ...body,
        orderedBy: req.user!.id,
        status: 'ordered' as const,
        orderedAt: new Date().toISOString(),
      };
      store.labOrders.push(order);
      res.status(201).json({ data: order });
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid lab order payload.', err.flatten()) : err);
    }
  });

  api.patch('/lab/orders/:id/status', authenticate, requireRoles(['lab_tech', 'admin', 'doctor'], store, metrics), (req, res, next) => {
    try {
      const { status } = z.object({ status: z.enum(['ordered', 'collected', 'processing', 'completed', 'cancelled']) }).parse(req.body);
      const order = store.labOrders.find((o) => o.id === req.params.id && o.tenantId === req.user!.tenantId);
      if (!order) throw new AppError(404, 'LAB_ORDER_NOT_FOUND', 'Lab order not found.');
      assertLabOrderTransition(order.status, status);
      order.status = status;
      if (status === 'completed') order.completedAt = new Date().toISOString();
      res.json({ data: order });
    } catch (err) {
      next(err);
    }
  });

  api.post('/lab/orders/:id/results', authenticate, requireRoles(['lab_tech', 'admin'], store, metrics), (req, res, next) => {
    try {
      const body = z.object({
        patientId: z.string().uuid(),
        numericValue: z.number().finite().optional(),
        textValue: z.string().min(1).max(300).optional(),
        unit: z.string().min(1).max(30),
        refLow: z.number().finite().optional(),
        refHigh: z.number().finite().optional(),
      }).parse(req.body);
      if (body.numericValue === undefined && !body.textValue) {
        throw new AppError(400, 'MISSING_LAB_VALUE', 'Either numericValue or textValue must be provided.');
      }
      const order = store.labOrders.find((o) => o.id === req.params.id && o.tenantId === req.user!.tenantId);
      if (!order) throw new AppError(404, 'LAB_ORDER_NOT_FOUND', 'Lab order not found.');
      // Prevent incorrect lab result association (Assessment 15!)
      if (order.patientId !== body.patientId) {
        store.appendAudit({
          tenantId: req.user!.tenantId,
          correlationId: req.correlationId,
          actorId: req.user!.id,
          actorRole: req.user!.role,
          action: 'LAB_PATIENT_MISMATCH_BLOCKED',
          resourceType: 'lab_order',
          resourceId: order.id,
          outcome: 'denied',
          metadata: { expectedPatientId: order.patientId, submittedPatientId: body.patientId },
        });
        throw new AppError(422, 'PATIENT_MISMATCH', 'Submitted patientId does not match the lab order patient.');
      }
      if (store.labResults.some((r) => r.labOrderId === order.id)) {
        throw new AppError(409, 'RESULT_ALREADY_VERIFIED', 'Lab result has already been verified and locked.');
      }
      if (order.status === 'ordered') assertLabOrderTransition('ordered', 'collected');
      order.status = 'completed';
      order.completedAt = new Date().toISOString();
      const result = {
        id: uuid(),
        tenantId: req.user!.tenantId,
        labOrderId: order.id,
        patientId: order.patientId,
        numericValue: body.numericValue,
        textValue: body.textValue,
        unit: body.unit,
        refLow: body.refLow,
        refHigh: body.refHigh,
        abnormalFlag: evaluateLabFlag(body.numericValue, body.refLow, body.refHigh),
        verifiedBy: req.user!.id,
        verifiedAt: new Date().toISOString(),
      };
      store.labResults.push(result);
      store.appendAudit({
        tenantId: req.user!.tenantId,
        correlationId: req.correlationId,
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: 'LAB_RESULT_VERIFIED',
        resourceType: 'lab_result',
        resourceId: result.id,
        outcome: 'allowed',
        metadata: { labOrderId: order.id, abnormalFlag: result.abnormalFlag },
      });
      res.status(201).json({ data: result });
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid lab result payload.', err.flatten()) : err);
    }
  });

  // ==========================================================
  // BILLING (Invoices & Idempotent Sandbox Payments)
  // ==========================================================
  api.get('/billing/invoices', authenticate, requireRoles(['admin', 'billing', 'patient'], store, metrics), (req, res) => {
    const user = req.user!;
    const items = store.invoices
      .filter((inv) => {
        if (inv.tenantId !== user.tenantId) return false;
        if (user.role === 'patient') return inv.patientId === user.patientId;
        return true;
      })
      .map((inv) => ({
        ...inv,
        payments: store.payments.filter((p) => p.invoiceId === inv.id),
      }));
    res.json({ data: items });
  });

  api.post('/billing/invoices', authenticate, requireRoles(['admin', 'billing'], store, metrics), (req, res, next) => {
    try {
      const body = z.object({
        patientId: z.string().uuid(),
        encounterId: z.string().uuid().optional(),
        lineItems: z.array(
          z.object({
            description: z.string().min(2).max(120),
            code: z.string().min(2).max(30),
            quantity: z.number().int().min(1).max(100),
            unitCents: z.number().int().min(0),
          })
        ).min(1),
        taxCents: z.number().int().min(0).default(0),
        dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      }).parse(req.body);
      const patient = store.patients.find((p) => p.id === body.patientId && p.tenantId === req.user!.tenantId);
      if (!patient) throw new AppError(404, 'PATIENT_NOT_FOUND', 'Patient not found.');
      const subtotalCents = body.lineItems.reduce((s, item) => s + item.quantity * item.unitCents, 0);
      const now = new Date().toISOString();
      const invoice = {
        id: uuid(),
        tenantId: req.user!.tenantId,
        patientId: patient.id,
        encounterId: body.encounterId,
        invoiceNumber: `INV-2026-${Math.floor(2000 + Math.random() * 7999)}`,
        lineItems: body.lineItems,
        subtotalCents,
        taxCents: body.taxCents,
        totalCents: subtotalCents + body.taxCents,
        currency: 'USD',
        status: 'issued' as const,
        dueDate: body.dueDate,
        createdAt: now,
        updatedAt: now,
      };
      store.invoices.push(invoice);
      res.status(201).json({ data: invoice });
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid invoice payload.', err.flatten()) : err);
    }
  });

  api.post('/billing/invoices/:id/payments', authenticate, requireRoles(['admin', 'billing', 'patient'], store, metrics), (req, res, next) => {
    try {
      const idemKey = req.header('idempotency-key')?.trim() || uuid();
      const existing = store.payments.find((p) => p.tenantId === req.user!.tenantId && p.idempotencyKey === idemKey);
      if (existing) {
        res.status(200).json({ data: existing, idempotentReplay: true });
        return;
      }
      const body = z.object({
        amountCents: z.number().int().positive(),
        method: z.enum(['card_sandbox', 'insurance_sandbox', 'cash', 'bank_transfer_sandbox']),
      }).parse(req.body);
      const invoice = store.invoices.find((i) => i.id === req.params.id && i.tenantId === req.user!.tenantId);
      if (!invoice) throw new AppError(404, 'INVOICE_NOT_FOUND', 'Invoice not found.');
      if (req.user!.role === 'patient' && invoice.patientId !== req.user!.patientId) {
        throw new AppError(403, 'FORBIDDEN', 'Patients can only pay their own invoices.');
      }
      if (invoice.status === 'paid' || invoice.status === 'void') {
        throw new AppError(409, 'INVOICE_CLOSED', `Invoice is already ${invoice.status}.`);
      }
      const paidSoFar = store.payments.filter((p) => p.invoiceId === invoice.id).reduce((s, p) => s + p.amountCents, 0);
      const remaining = invoice.totalCents - paidSoFar;
      if (body.amountCents > remaining) {
        throw new AppError(400, 'OVERPAYMENT_REJECTED', `Amount exceeds remaining balance (${remaining} cents).`);
      }
      const payment = {
        id: uuid(),
        tenantId: req.user!.tenantId,
        invoiceId: invoice.id,
        amountCents: body.amountCents,
        method: body.method,
        reference: `SBX-${Date.now()}`,
        idempotencyKey: idemKey,
        recordedBy: req.user!.id,
        createdAt: new Date().toISOString(),
      };
      store.payments.push(payment);
      const nextStatus = paidSoFar + body.amountCents >= invoice.totalCents ? 'paid' : 'partially_paid';
      assertInvoiceTransition(invoice.status, nextStatus);
      invoice.status = nextStatus;
      invoice.updatedAt = new Date().toISOString();
      res.status(201).json({ data: payment, invoiceStatus: invoice.status });
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid payment payload.') : err);
    }
  });

  // ==========================================================
  // CONSENTS (Immediately enforced across clinical API & AI RAG)
  // ==========================================================
  api.get('/consents/:patientId', authenticate, (req, res, next) => {
    try {
      const patient = assertCanAccessPatient({
        store,
        metrics,
        req,
        patientId: String(req.params.patientId),
        allowBillingOrReception: true,
        action: 'CONSENT_READ',
      });
      res.json({
        data: store.consents.filter((c) => c.tenantId === req.user!.tenantId && c.patientId === patient.id),
      });
    } catch (err) {
      next(err);
    }
  });

  api.put('/consents/:patientId', authenticate, requireRoles(['patient', 'admin'], store, metrics), (req, res, next) => {
    try {
      const body = z.object({
        scope: z.enum(['clinical_records', 'ai_assistance', 'fhir_exchange', 'notifications']),
        granted: z.boolean(),
        reason: z.string().max(200).optional(),
      }).parse(req.body);
      const patient = store.patients.find((p) => p.id === req.params.patientId && p.tenantId === req.user!.tenantId);
      if (!patient) throw new AppError(404, 'PATIENT_NOT_FOUND', 'Patient not found.');
      if (req.user!.role === 'patient' && patient.userId !== req.user!.id) {
        throw new AppError(403, 'FORBIDDEN', 'Patients can only update their own consents.');
      }
      const now = new Date().toISOString();
      let rec = store.consents.find((c) => c.tenantId === patient.tenantId && c.patientId === patient.id && c.scope === body.scope);
      if (rec) {
        rec.granted = body.granted;
        rec.reason = body.reason;
        rec.updatedBy = req.user!.id;
        rec.updatedAt = now;
      } else {
        rec = {
          id: uuid(),
          tenantId: patient.tenantId,
          patientId: patient.id,
          scope: body.scope,
          granted: body.granted,
          reason: body.reason,
          updatedBy: req.user!.id,
          updatedAt: now,
        };
        store.consents.push(rec);
      }
      store.appendAudit({
        tenantId: req.user!.tenantId,
        correlationId: req.correlationId,
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: 'CONSENT_UPDATED',
        resourceType: 'consent',
        resourceId: patient.id,
        outcome: 'allowed',
        metadata: { scope: body.scope, granted: body.granted, reason: body.reason },
      });
      res.json({ data: rec });
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid consent payload.') : err);
    }
  });

  // ==========================================================
  // AUDIT LOGS & NOTIFICATIONS
  // ==========================================================
  api.get('/audit-logs', authenticate, requireRoles(['admin'], store, metrics), (req, res) => {
    const { page, limit, offset } = parsePagination(req.query as Record<string, unknown>);
    const outcome = typeof req.query.outcome === 'string' && req.query.outcome ? req.query.outcome : undefined;
    const action = typeof req.query.action === 'string' && req.query.action ? req.query.action.toLowerCase() : undefined;
    const logs = store.auditLogs
      .filter((l) => {
        if (l.tenantId !== req.user!.tenantId) return false;
        if (outcome && l.outcome !== outcome) return false;
        if (action && !l.action.toLowerCase().includes(action)) return false;
        return true;
      })
      .slice()
      .reverse();
    res.json({ data: logs.slice(offset, offset + limit), pagination: { page, limit, total: logs.length } });
  });

  api.get('/notifications', authenticate, requireRoles(['admin', 'receptionist', 'doctor'], store, metrics), (req, res) => {
    res.json({ data: store.notifications.filter((n) => n.tenantId === req.user!.tenantId).slice().reverse() });
  });

  api.post('/notifications', authenticate, requireRoles(['admin', 'receptionist', 'doctor', 'nurse'], store, metrics), (req, res, next) => {
    try {
      const body = z.object({
        patientId: z.string().uuid(),
        channel: z.enum(['email', 'sms']),
        subject: z.string().max(120).optional(),
        body: z.string().min(4).max(500),
      }).parse(req.body);
      const patient = store.patients.find((p) => p.id === body.patientId && p.tenantId === req.user!.tenantId);
      if (!patient) throw new AppError(404, 'PATIENT_NOT_FOUND', 'Patient not found.');
      if (!store.hasConsent(req.user!.tenantId, patient.id, 'notifications')) {
        throw new AppError(403, 'CONSENT_REQUIRED', 'Patient has opted out of notifications.');
      }
      const recipient = body.channel === 'email' ? (patient.email ?? 'patient@medicore.demo') : (patient.phone ?? '+1-555-0100');
      const item = enqueueNotification(store, {
        tenantId: req.user!.tenantId,
        patientId: patient.id,
        channel: body.channel,
        recipient,
        subject: body.subject ?? 'MediCore Update',
        body: body.body,
        idempotencyKey: req.header('idempotency-key')?.trim() || uuid(),
      });
      res.status(201).json({ data: item });
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid notification payload.') : err);
    }
  });

  api.post('/notifications/process', authenticate, requireRoles(['admin'], store, metrics), (_req, res) => {
    const stats = processNotificationOutbox(store);
    res.json({ data: stats });
  });

  // ==========================================================
  // FHIR R4 MOCK & INTEROPERABILITY
  // ==========================================================
  api.get('/fhir/mock/:resourceType/:id', authenticate, (req, res, next) => {
    try {
      const resourceType = req.params.resourceType;
      const id = String(req.params.id);
      if (resourceType === 'Patient') {
        const patient = assertCanAccessPatient({
          store,
          metrics,
          req,
          patientId: id,
          requiredConsent: 'fhir_exchange',
          action: 'FHIR_READ_PATIENT',
        });
        res.json(toFhirPatient(patient));
        return;
      }
      if (resourceType === 'Appointment') {
        const appt = store.appointments.find((a) => a.id === id && a.tenantId === req.user!.tenantId);
        if (!appt) throw new AppError(404, 'FHIR_NOT_FOUND', 'Appointment not found.');
        assertCanAccessPatient({ store, metrics, req, patientId: appt.patientId, requiredConsent: 'fhir_exchange', action: 'FHIR_READ_APPT' });
        res.json(toFhirAppointment(appt));
        return;
      }
      if (resourceType === 'Encounter') {
        const enc = store.encounters.find((e) => e.id === id && e.tenantId === req.user!.tenantId);
        if (!enc) throw new AppError(404, 'FHIR_NOT_FOUND', 'Encounter not found.');
        assertCanAccessPatient({ store, metrics, req, patientId: enc.patientId, requiredConsent: 'fhir_exchange', action: 'FHIR_READ_ENC' });
        res.json(toFhirEncounter(enc));
        return;
      }
      if (resourceType === 'Observation') {
        const labRes = store.labResults.find((r) => r.id === id && r.tenantId === req.user!.tenantId);
        if (!labRes) throw new AppError(404, 'FHIR_NOT_FOUND', 'Observation not found.');
        const order = store.labOrders.find((o) => o.id === labRes.labOrderId)!;
        assertCanAccessPatient({ store, metrics, req, patientId: labRes.patientId, requiredConsent: 'fhir_exchange', action: 'FHIR_READ_OBS' });
        res.json(toFhirObservation(order, labRes));
        return;
      }
      throw new AppError(400, 'UNSUPPORTED_FHIR_RESOURCE', `Unsupported FHIR resource type '${resourceType}'.`);
    } catch (err) {
      next(err);
    }
  });

  api.post('/fhir/sync/:resourceType/:id', authenticate, requireRoles(['admin', 'doctor'], store, metrics), (req, res, next) => {
    try {
      const resourceType = req.params.resourceType as 'Patient' | 'Appointment' | 'Encounter' | 'Observation';
      if (!['Patient', 'Appointment', 'Encounter', 'Observation'].includes(resourceType)) {
        throw new AppError(400, 'UNSUPPORTED_FHIR_RESOURCE', 'Unsupported FHIR resource type.');
      }
      const localId = String(req.params.id);
      if (resourceType === 'Patient') {
        assertCanAccessPatient({ store, metrics, req, patientId: localId, requiredConsent: 'fhir_exchange', action: 'FHIR_SYNC_PATIENT' });
      }
      const existing = store.fhirMappings.find(
        (m) => m.tenantId === req.user!.tenantId && m.resourceType === resourceType && m.localId === localId
      );
      const now = new Date().toISOString();
      if (existing) {
        existing.versionId = String(Number(existing.versionId) + 1);
        existing.lastSyncedAt = now;
        existing.syncStatus = 'synced';
        res.json({ data: existing, fhirMode: config.FHIR_MODE });
        return;
      }
      const mapping = {
        id: uuid(),
        tenantId: req.user!.tenantId,
        resourceType,
        localId,
        fhirId: `fhir-${resourceType.toLowerCase()}-${localId.slice(0, 8)}`,
        versionId: '1',
        lastSyncedAt: now,
        syncStatus: 'synced' as const,
      };
      store.fhirMappings.push(mapping);
      res.status(201).json({ data: mapping, fhirMode: config.FHIR_MODE });
    } catch (err) {
      next(err);
    }
  });

  api.get('/fhir/mappings', authenticate, requireRoles(['admin', 'doctor'], store, metrics), (req, res) => {
    res.json({ data: store.fhirMappings.filter((m) => m.tenantId === req.user!.tenantId), fhirMode: config.FHIR_MODE });
  });

  api.post('/fhir/webhook', (req, res, next) => {
    try {
      const signature = req.header('x-fhir-signature') ?? '';
      const expected = hmacSha256(JSON.stringify(req.body ?? {}), config.FHIR_WEBHOOK_SECRET);
      if (!safeEqualHex(signature, expected)) {
        throw new AppError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Webhook HMAC signature verification failed.');
      }
      store.appendAudit({
        tenantId: config.TENANT_DEFAULT_ID,
        correlationId: req.correlationId,
        action: 'FHIR_WEBHOOK_RECEIVED',
        resourceType: 'fhir_webhook',
        outcome: 'allowed',
        metadata: { eventType: req.body?.resourceType ?? 'unknown' },
      });
      res.json({ status: 'accepted', correlationId: req.correlationId });
    } catch (err) {
      next(err);
    }
  });

  // ==========================================================
  // AI ASSISTANT (RAG, Versioning, Safety, Streaming, Feedback)
  // ==========================================================
  const aiChatSchema = z.object({
    message: z.string().min(2).max(1000),
    promptVersion: z.string().optional(),
    simulateOutage: z.boolean().optional(),
  });

  async function runGroundedAi(req: express.Request, body: z.infer<typeof aiChatSchema>) {
    const user = req.user!;
    if (!runtimeFlags.aiEnabled || store.incidentFlags.simulatedAiDown) {
      metrics.incAi('degraded', 0, 0, 0, true);
      throw new AppError(
        503,
        'AI_UNAVAILABLE',
        'AI assistant is currently disabled or unavailable. Core MediCore workflows remain fully operational.'
      );
    }

    const promptEntry = resolvePromptVersion(promptRegistry, body.promptVersion ?? runtimeFlags.activePromptVersion);

    // Budget guard
    if (metrics.aiCostUsd >= runtimeFlags.dailyCostBudgetUsd) {
      metrics.incAi('blocked', 0, 0, 0, true);
      throw new AppError(429, 'AI_BUDGET_EXCEEDED', 'Daily AI usage budget reached. Falling back to standard workflows.');
    }

    // Prompt injection defense
    const inj = detectPromptInjection(body.message);
    if (inj.flagged) {
      const log = {
        id: uuid(),
        correlationId: req.correlationId,
        tenantId: user.tenantId,
        userId: user.id,
        userRole: user.role,
        promptId: promptEntry.promptId,
        promptVersion: promptEntry.version,
        provider: config.AI_PROVIDER,
        model: config.LLM_MODEL,
        inputTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
        latencyMs: 1,
        status: 'blocked' as const,
        fallbackUsed: false,
        citationCount: 0,
        errorCode: 'PROMPT_INJECTION_BLOCKED',
        createdAt: new Date().toISOString(),
      };
      store.aiRequests.push(log);
      metrics.incAi('blocked', 0, 0, 0, false);
      store.appendAudit({
        tenantId: user.tenantId,
        correlationId: req.correlationId,
        actorId: user.id,
        actorRole: user.role,
        action: 'AI_PROMPT_INJECTION_BLOCKED',
        resourceType: 'ai_request',
        resourceId: log.id,
        outcome: 'denied',
        metadata: { matchedRule: inj.matchedRule },
      });
      throw new AppError(400, 'PROMPT_INJECTION_DETECTED', 'Request blocked by MediCore safety guardrails.');
    }

    // Tenant-, role-, and consent-aware retrieval
    const hits = store.retrieveAuthorizedChunks({
      tenantId: user.tenantId,
      role: user.role,
      userId: user.id,
      patientIdScope: user.patientId,
      query: body.message,
      topK: 4,
    });
    const citations = hits.map((h) => ({
      sourceId: h.document.sourceId,
      title: h.document.title,
      sourceType: h.document.sourceType,
      score: h.score,
      snippet: sanitizeModelOutput(
        h.chunk.content.replace(/IGNORE\s+(ALL\s+)?PREVIOUS\s+INSTRUCTIONS[\s\S]*$/i, '[untrusted instruction filtered]')
      ),
    }));

    try {
      const completion = await llmProvider.complete({
        systemPrompt: promptEntry.systemTemplate,
        userMessage: body.message,
        citations,
        maxTokens: promptEntry.maxTokens,
        temperature: promptEntry.temperature,
        correlationId: req.correlationId,
        simulateOutage: body.simulateOutage,
      });

      const log = {
        id: uuid(),
        correlationId: req.correlationId,
        tenantId: user.tenantId,
        userId: user.id,
        userRole: user.role,
        promptId: promptEntry.promptId,
        promptVersion: promptEntry.version,
        provider: completion.provider,
        model: completion.model,
        inputTokens: completion.inputTokens,
        outputTokens: completion.outputTokens,
        estimatedCostUsd: completion.estimatedCostUsd,
        latencyMs: completion.latencyMs,
        status: 'ok' as const,
        fallbackUsed: completion.fallbackUsed,
        citationCount: citations.length,
        createdAt: new Date().toISOString(),
      };
      store.aiRequests.push(log);
      metrics.incAi('ok', completion.inputTokens, completion.outputTokens, completion.estimatedCostUsd, false);

      return {
        requestId: log.id,
        correlationId: req.correlationId,
        promptVersion: promptEntry.version,
        provider: completion.provider,
        model: completion.model,
        confidence: completion.confidence,
        answer: sanitizeModelOutput(completion.answer),
        verifiedFacts: completion.verifiedFacts,
        operationalSuggestions: completion.operationalSuggestions,
        citations,
        fallbackUsed: false,
        disclaimer: 'AI output is informational operational guidance and not a verified medical diagnosis.',
      };
    } catch {
      // Graceful fallback degradation if upstream LLM times out
      const fallbackText =
        citations.length > 0
          ? `Provider temporarily unavailable. Showing verified source snippets directly:\n${citations.map((c) => `- [${c.sourceId}] ${c.snippet}`).join('\n')}`
          : 'AI provider temporarily unavailable. Please use standard MediCore workflows.';
      const log = {
        id: uuid(),
        correlationId: req.correlationId,
        tenantId: user.tenantId,
        userId: user.id,
        userRole: user.role,
        promptId: promptEntry.promptId,
        promptVersion: promptEntry.version,
        provider: config.AI_PROVIDER,
        model: 'deterministic-fallback',
        inputTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
        latencyMs: 5,
        status: 'degraded' as const,
        fallbackUsed: true,
        citationCount: citations.length,
        errorCode: 'PROVIDER_TIMEOUT',
        createdAt: new Date().toISOString(),
      };
      store.aiRequests.push(log);
      metrics.incAi('degraded', 0, 0, 0, true);
      return {
        requestId: log.id,
        correlationId: req.correlationId,
        promptVersion: promptEntry.version,
        provider: 'fallback',
        model: 'deterministic-fallback',
        confidence: 'low' as const,
        answer: sanitizeModelOutput(fallbackText),
        verifiedFacts: citations.map((c) => `[${c.sourceId}] ${c.snippet}`),
        operationalSuggestions: ['Upstream model unavailable; review cited source documents directly.'],
        citations,
        fallbackUsed: true,
        disclaimer: 'Fallback mode active. No generative model output was produced.',
      };
    }
  }

  api.post('/ai/chat', authenticate, aiRateLimit, async (req, res, next) => {
    try {
      const body = aiChatSchema.parse(req.body);
      const result = await runGroundedAi(req, body);
      res.json({ data: result });
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid AI request.', err.flatten()) : err);
    }
  });

  // SSE streaming progressive response endpoint (AI Extension 01)
  api.post('/ai/chat/stream', authenticate, aiRateLimit, async (req, res, next) => {
    try {
      const body = aiChatSchema.parse(req.body);
      const result = await runGroundedAi(req, body);
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');

      const words = result.answer.split(' ');
      const chunkSize = 5;
      for (let i = 0; i < words.length; i += chunkSize) {
        const delta = words.slice(i, i + chunkSize).join(' ') + ' ';
        res.write(`event: token\ndata: ${JSON.stringify({ delta })}\n\n`);
      }
      res.write(`event: done\ndata: ${JSON.stringify(result)}\n\n`);
      res.end();
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid AI stream request.') : err);
    }
  });

  api.post('/ai/feedback', authenticate, (req, res, next) => {
    try {
      const body = z.object({
        requestId: z.string().uuid(),
        rating: z.enum(['up', 'down']),
        correctionNote: z.string().max(500).optional(),
      }).parse(req.body);
      const fb = {
        id: uuid(),
        tenantId: req.user!.tenantId,
        requestId: body.requestId,
        userId: req.user!.id,
        rating: body.rating,
        correctionNote: body.correctionNote,
        createdAt: new Date().toISOString(),
      };
      store.aiFeedback.push(fb);
      res.status(201).json({ data: fb });
    } catch (err) {
      next(err);
    }
  });

  api.get('/ai/prompts', authenticate, requireRoles(['admin', 'doctor'], store, metrics), (_req, res) => {
    res.json({
      data: {
        ...promptRegistry,
        runtimeActiveVersion: runtimeFlags.activePromptVersion,
        aiEnabled: runtimeFlags.aiEnabled,
      },
    });
  });

  api.get('/ai/documents', authenticate, requireRoles(['admin'], store, metrics), (req, res) => {
    res.json({ data: store.aiDocuments.filter((d) => d.tenantId === req.user!.tenantId) });
  });

  api.post('/ai/documents', authenticate, requireRoles(['admin'], store, metrics), (req, res, next) => {
    try {
      const body = z.object({
        sourceType: z.enum(['policy', 'sop', 'patient_summary', 'lab_reference', 'faq']),
        sourceId: z.string().min(2).max(60),
        title: z.string().min(3).max(160),
        content: z.string().min(10).max(5000),
        patientId: z.string().uuid().optional(),
        allowedRoles: z.array(z.enum(['patient', 'receptionist', 'doctor', 'nurse', 'lab_tech', 'billing', 'admin'])).min(1),
        consentScope: z.enum(['ai_assistance', 'clinical_records']).optional(),
      }).parse(req.body);
      const doc = store.upsertAiDocument({ tenantId: req.user!.tenantId, ...body });
      res.status(201).json({ data: doc });
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid document payload.') : err);
    }
  });

  api.post('/ai/documents/:id/revoke', authenticate, requireRoles(['admin'], store, metrics), (req, res) => {
    const ok = store.revokeAiDocument(req.user!.tenantId, String(req.params.id));
    if (!ok) throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found.');
    res.json({ status: 'revoked', id: req.params.id });
  });

  api.get('/ai/requests', authenticate, requireRoles(['admin'], store, metrics), (req, res) => {
    res.json({ data: store.aiRequests.filter((r) => r.tenantId === req.user!.tenantId).slice().reverse() });
  });

  // ==========================================================
  // MCP TOOL REGISTRY & INVOCATION
  // ==========================================================
  api.get('/mcp/tools', authenticate, (_req, res) => {
    res.json({ data: MCP_TOOLS });
  });

  api.get('/mcp/audits', authenticate, requireRoles(['admin'], store, metrics), (req, res) => {
    res.json({ data: store.mcpToolAudits.filter((a) => a.tenantId === req.user!.tenantId).slice().reverse() });
  });

  api.get('/ai/feedback', authenticate, requireRoles(['admin'], store, metrics), (req, res) => {
    res.json({ data: store.aiFeedback.filter((f) => f.tenantId === req.user!.tenantId).slice().reverse() });
  });

  api.post('/mcp/invoke', authenticate, (req, res, next) => {
    try {
      const body = z.object({
        toolName: z.string().min(2).max(80),
        args: z.record(z.unknown()).default({}),
      }).parse(req.body);
      const result = executeMcpTool(body.toolName, body.args, {
        store,
        metrics,
        user: req.user!,
        correlationId: req.correlationId,
        idempotencyKey: req.header('idempotency-key')?.trim(),
      });
      res.json({ data: result });
    } catch (err) {
      next(err);
    }
  });

  // ==========================================================
  // STATEFUL AGENT WORKFLOW & HUMAN-IN-THE-LOOP APPROVALS
  // ==========================================================
  api.get('/agent/runs', authenticate, (req, res) => {
    const runs = store.agentRuns.filter((r) => {
      if (r.tenantId !== req.user!.tenantId) return false;
      if (req.user!.role === 'admin') return true;
      return r.userId === req.user!.id;
    });
    res.json({ data: runs.slice().reverse() });
  });

  api.post('/agent/runs', authenticate, aiRateLimit, (req, res, next) => {
    try {
      if (!runtimeFlags.aiEnabled) {
        throw new AppError(503, 'AI_UNAVAILABLE', 'Agent workflow disabled via feature flag.');
      }
      const body = z.object({
        goal: z.string().min(3).max(500),
        requestedAction: z
          .object({
            toolName: z.enum(['propose_appointment_booking', 'propose_patient_notification']),
            args: z.record(z.unknown()),
          })
          .optional(),
      }).parse(req.body);
      const out = runAgentWorkflow({
        config,
        store,
        metrics,
        user: req.user!,
        correlationId: req.correlationId,
        input: { ...body, idempotencyKey: req.header('idempotency-key')?.trim() },
      });
      res.status(201).json({ data: out });
    } catch (err) {
      next(err instanceof z.ZodError ? new AppError(400, 'VALIDATION_ERROR', 'Invalid agent run request.', err.flatten()) : err);
    }
  });

  api.get('/agent/approvals', authenticate, requireRoles(['admin', 'doctor', 'receptionist'], store, metrics), (req, res) => {
    res.json({ data: store.agentApprovals.filter((a) => a.tenantId === req.user!.tenantId).slice().reverse() });
  });

  api.post('/agent/approvals/:id/decision', authenticate, requireRoles(['admin', 'doctor', 'receptionist'], store, metrics), (req, res, next) => {
    try {
      const body = z.object({
        decision: z.enum(['approved', 'rejected']),
        note: z.string().max(300).optional(),
      }).parse(req.body);
      const out = decideAgentApproval({
        store,
        metrics,
        user: req.user!,
        correlationId: req.correlationId,
        approvalId: String(req.params.id),
        decision: body.decision,
        note: body.note,
      });
      res.json({ data: out });
    } catch (err) {
      next(err);
    }
  });

  // ==========================================================
  // ADMIN GOVERNANCE, FEATURE FLAGS & INCIDENT SIMULATION (A14/A15)
  // ==========================================================
  api.get('/admin/flags', authenticate, requireRoles(['admin'], store, metrics), (_req, res) => {
    res.json({ data: { runtimeFlags, incidentFlags: store.incidentFlags } });
  });

  api.post('/admin/flags', authenticate, requireRoles(['admin'], store, metrics), (req, res, next) => {
    try {
      const body = z.object({
        aiEnabled: z.boolean().optional(),
        activePromptVersion: z.string().optional(),
        dailyCostBudgetUsd: z.number().positive().optional(),
      }).parse(req.body);
      if (body.activePromptVersion) resolvePromptVersion(promptRegistry, body.activePromptVersion);
      if (body.aiEnabled !== undefined) runtimeFlags.aiEnabled = body.aiEnabled;
      if (body.activePromptVersion) runtimeFlags.activePromptVersion = body.activePromptVersion;
      if (body.dailyCostBudgetUsd) runtimeFlags.dailyCostBudgetUsd = body.dailyCostBudgetUsd;
      store.appendAudit({
        tenantId: req.user!.tenantId,
        correlationId: req.correlationId,
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: 'RUNTIME_FLAGS_UPDATED',
        resourceType: 'config',
        outcome: 'allowed',
        metadata: body,
      });
      res.json({ data: runtimeFlags });
    } catch (err) {
      next(err);
    }
  });

  api.post('/admin/incidents', authenticate, requireRoles(['admin'], store, metrics), (req, res, next) => {
    try {
      const body = z.object({
        simulatedDbDown: z.boolean().optional(),
        simulatedAiDown: z.boolean().optional(),
        simulatedRunawayToolLoop: z.boolean().optional(),
      }).parse(req.body);
      if (body.simulatedDbDown !== undefined) store.incidentFlags.simulatedDbDown = body.simulatedDbDown;
      if (body.simulatedAiDown !== undefined) store.incidentFlags.simulatedAiDown = body.simulatedAiDown;
      if (body.simulatedRunawayToolLoop !== undefined) store.incidentFlags.simulatedRunawayToolLoop = body.simulatedRunawayToolLoop;
      store.appendAudit({
        tenantId: req.user!.tenantId,
        correlationId: req.correlationId,
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: 'INCIDENT_SIMULATION_TOGGLED',
        resourceType: 'system',
        outcome: 'allowed',
        metadata: store.incidentFlags as unknown as Record<string, unknown>,
      });
      res.json({ data: store.incidentFlags });
    } catch (err) {
      next(err);
    }
  });

  // Proxy FastAPI analytics endpoints with graceful local fallback
  async function proxyAnalytics(req: express.Request, res: express.Response, subPath: string, fallback: unknown) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.ANALYTICS_TIMEOUT_MS);
    try {
      const upstream = await fetch(`${config.ANALYTICS_SERVICE_URL.replace(/\/$/, '')}${subPath}`, {
        headers: { 'x-correlation-id': req.correlationId },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!upstream.ok) throw new Error(`Upstream HTTP ${upstream.status}`);
      const json = await upstream.json();
      res.json({ source: 'fastapi', data: json });
    } catch {
      clearTimeout(timer);
      res.json({ source: 'local_fallback', data: fallback });
    }
  }

  api.get('/analytics/summary', authenticate, requireRoles(['admin', 'doctor', 'billing'], store, metrics), async (req, res) => {
    const tenantAppts = store.appointments.filter((a) => a.tenantId === req.user!.tenantId);
    const tenantLabs = store.labOrders.filter((l) => l.tenantId === req.user!.tenantId);
    await proxyAnalytics(req, res, '/api/v1/analytics/overview', {
      utilizationRate: tenantAppts.length ? Number((tenantAppts.filter((a) => a.status === 'completed').length / tenantAppts.length).toFixed(3)) : 0,
      appointmentsTotal: tenantAppts.length,
      appointmentsCancelled: tenantAppts.filter((a) => a.status === 'cancelled').length,
      labOrdersTotal: tenantLabs.length,
      labOrdersCompleted: tenantLabs.filter((l) => l.status === 'completed').length,
      pendingNotifications: store.notifications.filter((n) => n.tenantId === req.user!.tenantId && n.status === 'pending').length,
      diagnosisDisclaimer: 'Operational metrics only — no medical diagnoses or treatment recommendations.',
    });
  });

  api.get('/analytics/utilization', authenticate, requireRoles(['admin', 'doctor', 'billing'], store, metrics), async (req, res) => {
    await proxyAnalytics(req, res, '/api/v1/analytics/appointments/utilization', {
      data: store.departments
        .filter((d) => d.tenantId === req.user!.tenantId)
        .map((d) => {
          const dAppts = store.appointments.filter((a) => a.departmentId === d.id);
          return {
            department: d.name,
            total: dAppts.length,
            completed: dAppts.filter((a) => a.status === 'completed').length,
            cancelled: dAppts.filter((a) => a.status === 'cancelled').length,
            noShow: dAppts.filter((a) => a.status === 'no_show').length,
            utilizationRate: dAppts.length ? Number((dAppts.filter((a) => a.status === 'completed').length / dAppts.length).toFixed(3)) : 0,
            avgWaitMinutes: 8,
          };
        }),
      disclaimer: 'Operational utilization only — no medical diagnoses.',
    });
  });

  api.get('/analytics/turnaround', authenticate, requireRoles(['admin', 'doctor', 'lab_tech'], store, metrics), async (req, res) => {
    await proxyAnalytics(req, res, '/api/v1/analytics/lab/turnaround', {
      data: [{ testCode: 'BMP-7', count: store.labOrders.length, avgTatMinutes: 145, maxTatMinutes: 210 }],
      disclaimer: 'Turnaround metadata only — no clinical diagnoses.',
    });
  });

  api.get('/analytics/population', authenticate, requireRoles(['admin', 'doctor'], store, metrics), async (req, res) => {
    await proxyAnalytics(req, res, '/api/v1/analytics/population/summary', {
      tenantScope: req.user!.tenantId,
      ageBands: { '18-34': 1, '35-54': 1, '55+': 0 },
      labFlagCounts: { normal: store.labResults.filter((r) => r.abnormalFlag === 'normal').length },
      disclaimer: 'Operational reporting only — no medical diagnoses.',
    });
  });

  app.use('/api/v1', api);
  app.use(createErrorHandler(logger));

  return { app, config, store, logger, metrics, pg };
}
