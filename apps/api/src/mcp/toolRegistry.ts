import { z } from 'zod';
import { AppError, MetricsRegistry, uuid } from '../lib.js';
import type { MemoryHospitalStore } from '../store/memoryStore.js';
import type { AuthUser, Role } from '../types.js';
import { enqueueNotification } from '../services/workflow.js';
import { detectPromptInjection } from '../ai/safety.js';

export interface McpToolDefinition {
  name: string;
  description: string;
  accessMode: 'read' | 'write';
  requiresApproval: boolean;
  allowedRoles: Role[];
  timeoutMs: number;
  inputJsonSchema: Record<string, unknown>;
}

export interface ToolExecutionContext {
  store: MemoryHospitalStore;
  metrics: MetricsRegistry;
  user: AuthUser;
  correlationId: string;
  idempotencyKey?: string;
}

const lookupPatientSchema = z.object({
  patientId: z.string().uuid(),
});

const searchSlotsSchema = z.object({
  providerId: z.string().uuid().optional(),
  dateIso: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

const queryLabOrdersSchema = z.object({
  patientId: z.string().uuid().optional(),
  status: z.enum(['ordered', 'collected', 'processing', 'completed', 'cancelled']).optional(),
});

const searchKbSchema = z.object({
  query: z.string().min(2).max(200),
});

const proposeAppointmentSchema = z.object({
  patientId: z.string().uuid(),
  providerId: z.string().uuid(),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  reason: z.string().min(3).max(200),
});

const proposeNotificationSchema = z.object({
  patientId: z.string().uuid(),
  channel: z.enum(['email', 'sms']),
  subject: z.string().min(2).max(120).optional(),
  body: z.string().min(5).max(400),
});

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'lookup_patient_summary',
    description: 'Read-only authorized summary of a patient (demographics, allergies, active consent scopes).',
    accessMode: 'read',
    requiresApproval: false,
    allowedRoles: ['admin', 'doctor', 'nurse', 'patient'],
    timeoutMs: 3000,
    inputJsonSchema: {
      type: 'object',
      required: ['patientId'],
      properties: { patientId: { type: 'string', format: 'uuid' } },
      additionalProperties: false,
    },
  },
  {
    name: 'search_available_slots',
    description: 'Read-only search for provider schedule availability and existing booked slots on a date.',
    accessMode: 'read',
    requiresApproval: false,
    allowedRoles: ['admin', 'doctor', 'nurse', 'receptionist', 'patient'],
    timeoutMs: 3000,
    inputJsonSchema: {
      type: 'object',
      required: ['dateIso'],
      properties: {
        providerId: { type: 'string', format: 'uuid' },
        dateIso: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'query_lab_orders',
    description: 'Read-only list of authorized laboratory orders and verified results metadata.',
    accessMode: 'read',
    requiresApproval: false,
    allowedRoles: ['admin', 'doctor', 'nurse', 'lab_tech', 'patient'],
    timeoutMs: 3000,
    inputJsonSchema: {
      type: 'object',
      properties: {
        patientId: { type: 'string', format: 'uuid' },
        status: { type: 'string', enum: ['ordered', 'collected', 'processing', 'completed', 'cancelled'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'search_clinical_kb',
    description: 'Read-only tenant-, role-, and consent-aware retrieval over approved hospital SOPs and summaries.',
    accessMode: 'read',
    requiresApproval: false,
    allowedRoles: ['admin', 'doctor', 'nurse', 'receptionist', 'lab_tech', 'billing', 'patient'],
    timeoutMs: 3000,
    inputJsonSchema: {
      type: 'object',
      required: ['query'],
      properties: { query: { type: 'string', minLength: 2, maxLength: 200 } },
      additionalProperties: false,
    },
  },
  {
    name: 'propose_appointment_booking',
    description: 'Write tool (requires human approval): schedules a conflict-checked appointment with idempotency.',
    accessMode: 'write',
    requiresApproval: true,
    allowedRoles: ['admin', 'receptionist', 'doctor'],
    timeoutMs: 4000,
    inputJsonSchema: {
      type: 'object',
      required: ['patientId', 'providerId', 'startsAt', 'endsAt', 'reason'],
      properties: {
        patientId: { type: 'string', format: 'uuid' },
        providerId: { type: 'string', format: 'uuid' },
        startsAt: { type: 'string', format: 'date-time' },
        endsAt: { type: 'string', format: 'date-time' },
        reason: { type: 'string', minLength: 3, maxLength: 200 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'propose_patient_notification',
    description: 'Write tool (requires human approval): queues a sandbox email/SMS reminder obeying patient notification consent.',
    accessMode: 'write',
    requiresApproval: true,
    allowedRoles: ['admin', 'receptionist', 'doctor', 'nurse'],
    timeoutMs: 4000,
    inputJsonSchema: {
      type: 'object',
      required: ['patientId', 'channel', 'body'],
      properties: {
        patientId: { type: 'string', format: 'uuid' },
        channel: { type: 'string', enum: ['email', 'sms'] },
        subject: { type: 'string' },
        body: { type: 'string', minLength: 5, maxLength: 400 },
      },
      additionalProperties: false,
    },
  },
];

export function executeMcpTool(
  toolName: string,
  rawArgs: unknown,
  ctx: ToolExecutionContext,
  options: { bypassApprovalGate?: boolean } = {}
): { status: 'ok' | 'approval_required'; output?: unknown; summary?: string } {
  const start = Date.now();
  const tool = MCP_TOOLS.find((t) => t.name === toolName);
  if (!tool) {
    ctx.metrics.incTool(toolName, 'denied');
    ctx.store.mcpToolAudits.push({
      id: uuid(),
      tenantId: ctx.user.tenantId,
      correlationId: ctx.correlationId,
      actorId: ctx.user.id,
      actorRole: ctx.user.role,
      toolName,
      accessMode: 'read',
      status: 'denied',
      durationMs: Date.now() - start,
      errorCode: 'TOOL_NOT_ALLOWLISTED',
      createdAt: new Date().toISOString(),
    });
    throw new AppError(403, 'TOOL_NOT_ALLOWLISTED', `Tool '${toolName}' is not in the approved allowlist.`);
  }

  if (!tool.allowedRoles.includes(ctx.user.role)) {
    ctx.metrics.incTool(toolName, 'denied');
    ctx.store.mcpToolAudits.push({
      id: uuid(),
      tenantId: ctx.user.tenantId,
      correlationId: ctx.correlationId,
      actorId: ctx.user.id,
      actorRole: ctx.user.role,
      toolName,
      accessMode: tool.accessMode,
      status: 'denied',
      durationMs: Date.now() - start,
      errorCode: 'FORBIDDEN_TOOL_ROLE',
      createdAt: new Date().toISOString(),
    });
    throw new AppError(403, 'FORBIDDEN_TOOL_ROLE', `Role '${ctx.user.role}' cannot invoke tool '${toolName}'.`);
  }

  // Prevent arbitrary URL/SQL/shell injection inside string args
  const rawStr = JSON.stringify(rawArgs ?? {});
  if (detectPromptInjection(rawStr).flagged) {
    ctx.metrics.incTool(toolName, 'denied');
    throw new AppError(400, 'UNSAFE_TOOL_ARGUMENTS', 'Tool arguments failed safety validation.');
  }

  // Write tools ALWAYS require explicit approval unless executed after HITL approval
  if (tool.requiresApproval && !options.bypassApprovalGate) {
    ctx.metrics.incTool(toolName, 'approval_required');
    ctx.store.mcpToolAudits.push({
      id: uuid(),
      tenantId: ctx.user.tenantId,
      correlationId: ctx.correlationId,
      actorId: ctx.user.id,
      actorRole: ctx.user.role,
      toolName,
      accessMode: 'write',
      status: 'approval_required',
      durationMs: Date.now() - start,
      createdAt: new Date().toISOString(),
    });
    return {
      status: 'approval_required',
      summary: `Write action '${toolName}' requires human approval before execution.`,
    };
  }

  try {
    let output: unknown;
    switch (toolName) {
      case 'lookup_patient_summary': {
        const args = lookupPatientSchema.parse(rawArgs);
        const patient = ctx.store.patients.find(
          (p) => p.id === args.patientId && p.tenantId === ctx.user.tenantId
        );
        if (!patient) throw new AppError(404, 'PATIENT_NOT_FOUND', 'Patient not found.');
        if (ctx.user.role === 'patient' && patient.userId !== ctx.user.id) {
          throw new AppError(403, 'FORBIDDEN', 'Cannot access another patient record.');
        }
        if (ctx.user.role === 'doctor' && patient.primaryDoctorId && patient.primaryDoctorId !== ctx.user.id) {
          throw new AppError(403, 'FORBIDDEN', 'Not assigned to this patient.');
        }
        if (ctx.user.role !== 'patient' && ctx.user.role !== 'admin' && !ctx.store.hasConsent(ctx.user.tenantId, patient.id, 'clinical_records')) {
          throw new AppError(403, 'CONSENT_REQUIRED', 'Clinical records consent revoked.');
        }
        output = {
          id: patient.id,
          mrn: patient.mrn,
          fullName: patient.fullName,
          allergies: patient.allergies,
          bloodGroup: patient.bloodGroup,
          aiConsentGranted: ctx.store.hasConsent(ctx.user.tenantId, patient.id, 'ai_assistance'),
        };
        break;
      }
      case 'search_available_slots': {
        const args = searchSlotsSchema.parse(rawArgs);
        const booked = ctx.store.appointments
          .filter(
            (a) =>
              a.tenantId === ctx.user.tenantId &&
              a.status !== 'cancelled' &&
              a.status !== 'no_show' &&
              (!args.providerId || a.providerId === args.providerId) &&
              a.startsAt.startsWith(args.dateIso)
          )
          .map((a) => ({ providerId: a.providerId, startsAt: a.startsAt, endsAt: a.endsAt, status: a.status }));
        output = { dateIso: args.dateIso, bookedCount: booked.length, bookedSlots: booked };
        break;
      }
      case 'query_lab_orders': {
        const args = queryLabOrdersSchema.parse(rawArgs);
        const orders = ctx.store.labOrders
          .filter((o) => {
            if (o.tenantId !== ctx.user.tenantId) return false;
            if (ctx.user.role === 'patient' && o.patientId !== ctx.user.patientId) return false;
            if (args.patientId && o.patientId !== args.patientId) return false;
            if (args.status && o.status !== args.status) return false;
            return true;
          })
          .map((o) => {
            const res = ctx.store.labResults.find((r) => r.labOrderId === o.id);
            return {
              id: o.id,
              testCode: o.testCode,
              testName: o.testName,
              priority: o.priority,
              status: o.status,
              flag: res?.abnormalFlag ?? 'pending',
            };
          });
        output = { count: orders.length, orders };
        break;
      }
      case 'search_clinical_kb': {
        const args = searchKbSchema.parse(rawArgs);
        const hits = ctx.store.retrieveAuthorizedChunks({
          tenantId: ctx.user.tenantId,
          role: ctx.user.role,
          userId: ctx.user.id,
          patientIdScope: ctx.user.patientId,
          query: args.query,
          topK: 4,
        });
        output = {
          hits: hits.map((h) => ({
            sourceId: h.document.sourceId,
            title: h.document.title,
            score: h.score,
            snippet: h.chunk.content,
          })),
        };
        break;
      }
      case 'propose_appointment_booking': {
        const args = proposeAppointmentSchema.parse(rawArgs);
        const idemKey = ctx.idempotencyKey ?? uuid();
        const existing = ctx.store.appointments.find(
          (a) => a.tenantId === ctx.user.tenantId && a.idempotencyKey === idemKey
        );
        if (existing) {
          output = { appointment: existing, idempotentReplay: true };
          break;
        }
        const patient = ctx.store.patients.find((p) => p.id === args.patientId && p.tenantId === ctx.user.tenantId);
        if (!patient) throw new AppError(404, 'PATIENT_NOT_FOUND', 'Patient not found.');
        if (new Date(args.endsAt) <= new Date(args.startsAt)) {
          throw new AppError(400, 'INVALID_TIME_RANGE', 'End time must be after start time.');
        }
        if (ctx.store.hasOverlappingAppointment(ctx.user.tenantId, args.providerId, args.startsAt, args.endsAt)) {
          ctx.metrics.appointmentsConflictTotal += 1;
          throw new AppError(409, 'APPOINTMENT_CONFLICT', 'Provider already has an overlapping appointment.');
        }
        const now = new Date().toISOString();
        const staff = ctx.store.staffProfiles.find((s) => s.userId === args.providerId);
        const appt = {
          id: uuid(),
          tenantId: ctx.user.tenantId,
          patientId: args.patientId,
          providerId: args.providerId,
          departmentId: staff?.departmentId ?? patient.departmentId ?? '10000000-0000-0000-0000-000000000002',
          startsAt: args.startsAt,
          endsAt: args.endsAt,
          timezone: staff?.timezone ?? 'UTC',
          reason: args.reason,
          status: 'scheduled' as const,
          idempotencyKey: idemKey,
          version: 1,
          createdBy: ctx.user.id,
          createdAt: now,
          updatedAt: now,
        };
        ctx.store.appointments.push(appt);
        output = { appointment: appt, idempotentReplay: false };
        break;
      }
      case 'propose_patient_notification': {
        const args = proposeNotificationSchema.parse(rawArgs);
        const patient = ctx.store.patients.find((p) => p.id === args.patientId && p.tenantId === ctx.user.tenantId);
        if (!patient) throw new AppError(404, 'PATIENT_NOT_FOUND', 'Patient not found.');
        if (!ctx.store.hasConsent(ctx.user.tenantId, patient.id, 'notifications')) {
          throw new AppError(403, 'CONSENT_REQUIRED', 'Patient has opted out of notifications.');
        }
        const recipient = args.channel === 'email' ? (patient.email ?? 'patient@medicore.demo') : (patient.phone ?? '+1-555-0100');
        const notif = enqueueNotification(ctx.store, {
          tenantId: ctx.user.tenantId,
          patientId: patient.id,
          channel: args.channel,
          recipient,
          subject: args.subject ?? 'MediCore Care Update',
          body: args.body,
          idempotencyKey: ctx.idempotencyKey ?? uuid(),
        });
        output = { notification: notif };
        break;
      }
      default:
        throw new AppError(403, 'TOOL_NOT_ALLOWLISTED', 'Unknown tool.');
    }

    ctx.metrics.incTool(toolName, 'ok');
    ctx.store.mcpToolAudits.push({
      id: uuid(),
      tenantId: ctx.user.tenantId,
      correlationId: ctx.correlationId,
      actorId: ctx.user.id,
      actorRole: ctx.user.role,
      toolName,
      accessMode: tool.accessMode,
      status: 'ok',
      durationMs: Date.now() - start,
      createdAt: new Date().toISOString(),
    });
    return { status: 'ok', output };
  } catch (err) {
    ctx.metrics.incTool(toolName, 'error');
    ctx.store.mcpToolAudits.push({
      id: uuid(),
      tenantId: ctx.user.tenantId,
      correlationId: ctx.correlationId,
      actorId: ctx.user.id,
      actorRole: ctx.user.role,
      toolName,
      accessMode: tool.accessMode,
      status: 'error',
      durationMs: Date.now() - start,
      errorCode: err instanceof AppError ? err.code : 'TOOL_ERROR',
      createdAt: new Date().toISOString(),
    });
    throw err;
  }
}
