import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { AppConfig } from '../config.js';
import { AppError, MetricsRegistry, StructuredLogger, uuid } from '../lib.js';
import type { MemoryHospitalStore } from '../store/memoryStore.js';
import type { AuthUser, ConsentScope, Role } from '../types.js';

declare global {
  namespace Express {
    interface Request {
      correlationId: string;
      user?: AuthUser;
      startTimeMs: number;
    }
  }
}

export function createCorrelationMiddleware(logger: StructuredLogger, metrics: MetricsRegistry) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const incoming = req.header('x-correlation-id') || req.header('x-request-id');
    const correlationId = incoming && incoming.length <= 128 ? incoming : uuid();
    req.correlationId = correlationId;
    req.startTimeMs = Date.now();
    res.setHeader('x-correlation-id', correlationId);

    res.on('finish', () => {
      const durationMs = Date.now() - req.startTimeMs;
      const route = req.route?.path ? `${req.baseUrl}${req.route.path}` : req.path;
      metrics.incHttp(req.method, route, res.statusCode, durationMs);
      logger.info('http_request', {
        correlationId,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        durationMs,
        actorRole: req.user?.role,
      });
    });

    next();
  };
}

// Lightweight in-memory sliding-window rate limiter per IP + route bucket
export function createRateLimiter(options: { windowMs: number; max: number; bucket: string }) {
  const hits = new Map<string, number[]>();
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (process.env.NODE_ENV === 'test' && req.header('x-test-enforce-rate-limit') !== 'true') {
      return next();
    }
    const key = `${options.bucket}:${req.user?.id ?? req.ip ?? 'anon'}`;
    const now = Date.now();
    const valid = (hits.get(key) ?? []).filter((ts) => now - ts < options.windowMs);
    if (valid.length >= options.max) {
      return next(new AppError(429, 'RATE_LIMITED', 'Too many requests. Please wait before retrying.'));
    }
    valid.push(now);
    hits.set(key, valid);
    next();
  };
}

export function signAccessToken(user: AuthUser, config: AppConfig): string {
  return jwt.sign(
    {
      sub: user.id,
      tenantId: user.tenantId,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      departmentId: user.departmentId,
      patientId: user.patientId,
    },
    config.JWT_ACCESS_SECRET,
    { expiresIn: config.JWT_ACCESS_TTL as jwt.SignOptions['expiresIn'] }
  );
}

export function createAuthMiddleware(config: AppConfig, store: MemoryHospitalStore) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const authHeader = req.header('authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return next(new AppError(401, 'UNAUTHORIZED', 'Authentication token required.'));
    }
    const token = authHeader.slice(7).trim();
    try {
      const payload = jwt.verify(token, config.JWT_ACCESS_SECRET) as jwt.JwtPayload;
      const userId = String(payload.sub);
      const userRecord = store.users.find((u) => u.id === userId && u.tenantId === payload.tenantId);
      if (!userRecord || !userRecord.isActive) {
        return next(new AppError(401, 'UNAUTHORIZED', 'Account is inactive or invalid.'));
      }
      const staff = store.staffProfiles.find((s) => s.userId === userRecord.id);
      const patient = store.patients.find((p) => p.userId === userRecord.id);
      req.user = {
        id: userRecord.id,
        tenantId: userRecord.tenantId,
        email: userRecord.email,
        fullName: userRecord.fullName,
        role: userRecord.role,
        departmentId: staff?.departmentId ?? patient?.departmentId,
        patientId: patient?.id,
      };
      next();
    } catch {
      next(new AppError(401, 'INVALID_TOKEN', 'Access token is invalid or expired.'));
    }
  };
}

export function requireRoles(roles: Role[], store: MemoryHospitalStore, metrics: MetricsRegistry) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(new AppError(401, 'UNAUTHORIZED', 'Authentication required.'));
    }
    if (!roles.includes(req.user.role)) {
      metrics.authDeniedTotal += 1;
      store.appendAudit({
        tenantId: req.user.tenantId,
        correlationId: req.correlationId,
        actorId: req.user.id,
        actorRole: req.user.role,
        action: 'RBAC_DENIED',
        resourceType: 'route',
        resourceId: req.path,
        outcome: 'denied',
        ipAddress: req.ip,
        metadata: { requiredRoles: roles, method: req.method },
      });
      return next(new AppError(403, 'FORBIDDEN', 'Your role does not have permission for this action.'));
    }
    next();
  };
}

/**
 * Record-level authorization & anti-IDOR check for patient clinical records.
 * Enforces:
 * 1) Strict tenant isolation
 * 2) Role + care-team / ownership relationship
 * 3) Patient consent verification (when required)
 */
export function assertCanAccessPatient(params: {
  store: MemoryHospitalStore;
  metrics: MetricsRegistry;
  req: Request;
  patientId: string;
  requiredConsent?: ConsentScope;
  allowBillingOrReception?: boolean;
  action: string;
}) {
  const { store, metrics, req, patientId, requiredConsent, allowBillingOrReception, action } = params;
  const user = req.user;
  if (!user) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');

  const patient = store.patients.find((p) => p.id === patientId);
  // Anti-IDOR / cross-tenant: return 404 so callers cannot enumerate other tenants' IDs
  if (!patient || patient.tenantId !== user.tenantId) {
    metrics.authDeniedTotal += 1;
    store.appendAudit({
      tenantId: user.tenantId,
      correlationId: req.correlationId,
      actorId: user.id,
      actorRole: user.role,
      action,
      resourceType: 'patient',
      resourceId: patientId,
      outcome: 'denied',
      ipAddress: req.ip,
      metadata: { reason: 'not_found_or_cross_tenant' },
    });
    throw new AppError(404, 'PATIENT_NOT_FOUND', 'Patient record not found.');
  }

  let permitted = false;
  switch (user.role) {
    case 'admin':
      permitted = true;
      break;
    case 'patient':
      permitted = patient.userId === user.id || user.patientId === patient.id;
      break;
    case 'doctor':
      // Care-team check: assigned primary doctor OR active appointment/encounter provider
      permitted =
        patient.primaryDoctorId === user.id ||
        store.appointments.some(
          (a) => a.tenantId === user.tenantId && a.patientId === patient.id && a.providerId === user.id
        ) ||
        store.encounters.some(
          (e) => e.tenantId === user.tenantId && e.patientId === patient.id && e.providerId === user.id
        );
      break;
    case 'nurse':
      permitted = Boolean(user.departmentId && patient.departmentId === user.departmentId);
      break;
    case 'lab_tech':
      permitted = store.labOrders.some((lo) => lo.tenantId === user.tenantId && lo.patientId === patient.id);
      break;
    case 'receptionist':
    case 'billing':
      permitted = Boolean(allowBillingOrReception);
      break;
  }

  if (!permitted) {
    metrics.authDeniedTotal += 1;
    store.appendAudit({
      tenantId: user.tenantId,
      correlationId: req.correlationId,
      actorId: user.id,
      actorRole: user.role,
      action,
      resourceType: 'patient',
      resourceId: patientId,
      outcome: 'denied',
      ipAddress: req.ip,
      metadata: { reason: 'record_relationship_denied' },
    });
    throw new AppError(403, 'FORBIDDEN_RECORD_ACCESS', 'You are not authorized to access this patient record.');
  }

  // Enforce consent checks for non-self, non-emergency clinical/AI/FHIR access
  if (requiredConsent && user.role !== 'patient' && user.role !== 'admin') {
    const granted = store.hasConsent(user.tenantId, patient.id, requiredConsent);
    if (!granted) {
      metrics.authDeniedTotal += 1;
      store.appendAudit({
        tenantId: user.tenantId,
        correlationId: req.correlationId,
        actorId: user.id,
        actorRole: user.role,
        action,
        resourceType: 'consent',
        resourceId: patientId,
        outcome: 'denied',
        ipAddress: req.ip,
        metadata: { scope: requiredConsent, reason: 'consent_revoked' },
      });
      throw new AppError(
        403,
        'CONSENT_REQUIRED',
        `Patient has revoked or not granted '${requiredConsent}' consent.`
      );
    }
  }

  return patient;
}

export function createErrorHandler(logger: StructuredLogger) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    const correlationId = req.correlationId ?? uuid();
    if (err instanceof AppError) {
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
          details: err.details,
          correlationId,
        },
      });
      return;
    }

    const message = err instanceof Error ? err.message : 'Unexpected server error';
    if (message.includes('SIMULATED_DB_OUTAGE')) {
      logger.error('database_unavailable', { correlationId, path: req.path });
      res.status(503).json({
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Database is temporarily unavailable. Please try again later.',
          correlationId,
        },
      });
      return;
    }

    // Never expose stack traces or raw internals to clients
    logger.error('unhandled_error', { correlationId, path: req.path, message });
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred. Reference the correlationId with support.',
        correlationId,
      },
    });
  };
}
