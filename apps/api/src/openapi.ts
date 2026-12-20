import type { AppConfig } from './config.js';
import { MCP_TOOLS } from './mcp/toolRegistry.js';

export function buildOpenApiSpec(config: AppConfig) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'MediCore Hospital, Appointment & Patient Care API',
      version: '1.0.0',
      description:
        'Versioned REST API covering synthetic patient registration, RBAC/consent-enforced clinical workflows, FHIR R4 exchange mock, AI RAG assistant, MCP tool registry, and HITL agent orchestration.',
    },
    servers: [{ url: `http://localhost:${config.API_PORT}`, description: 'Local API server' }],
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      },
      schemas: {
        ErrorResponse: {
          type: 'object',
          properties: {
            error: {
              type: 'object',
              properties: {
                code: { type: 'string' },
                message: { type: 'string' },
                correlationId: { type: 'string' },
              },
            },
          },
        },
        AppointmentCreate: {
          type: 'object',
          required: ['patientId', 'providerId', 'startsAt', 'endsAt', 'reason'],
          properties: {
            patientId: { type: 'string', format: 'uuid' },
            providerId: { type: 'string', format: 'uuid' },
            departmentId: { type: 'string', format: 'uuid' },
            startsAt: { type: 'string', format: 'date-time' },
            endsAt: { type: 'string', format: 'date-time' },
            timezone: { type: 'string', example: 'UTC' },
            reason: { type: 'string' },
          },
        },
        AiChatRequest: {
          type: 'object',
          required: ['message'],
          properties: {
            message: { type: 'string', maxLength: 1000 },
            promptVersion: { type: 'string', example: 'v1.1.0' },
            patientId: { type: 'string', format: 'uuid' },
          },
        },
      },
    },
    security: [{ bearerAuth: [] }],
    paths: {
      '/health/live': { get: { summary: 'Liveness probe', security: [], responses: { '200': { description: 'OK' } } } },
      '/health/ready': { get: { summary: 'Readiness probe (DB & service status)', security: [], responses: { '200': { description: 'Ready' }, '503': { description: 'Unavailable' } } } },
      '/metrics': { get: { summary: 'Prometheus text metrics', security: [], responses: { '200': { description: 'Metrics text' } } } },
      '/api/v1/auth/login': { post: { summary: 'Authenticate and receive access + rotating refresh tokens', security: [], responses: { '200': { description: 'Authenticated' }, '401': { description: 'Invalid credentials' } } } },
      '/api/v1/auth/refresh': { post: { summary: 'Rotate refresh token and issue new access token', security: [], responses: { '200': { description: 'Rotated' }, '401': { description: 'Revoked or expired' } } } },
      '/api/v1/auth/logout': { post: { summary: 'Revoke refresh token', responses: { '200': { description: 'Logged out' } } } },
      '/api/v1/auth/me': { get: { summary: 'Current user profile and role', responses: { '200': { description: 'User profile' } } } },
      '/api/v1/docs': { get: { summary: 'Interactive OpenAPI HTML explorer', security: [], responses: { '200': { description: 'HTML Explorer' } } } },
      '/api/v1/departments': {
        get: { summary: 'List tenant departments', responses: { '200': { description: 'Departments list' } } },
        post: { summary: 'Create department (admin)', responses: { '201': { description: 'Created' }, '409': { description: 'Duplicate code' } } },
      },
      '/api/v1/staff': {
        get: { summary: 'List providers and hospital staff', responses: { '200': { description: 'Staff list' } } },
        post: { summary: 'Register staff member & profile (admin)', responses: { '201': { description: 'Created' }, '409': { description: 'Duplicate email' } } },
      },
      '/api/v1/providers/{id}/availability': {
        get: { summary: 'Get provider recurring shifts', responses: { '200': { description: 'Shifts' } } },
        post: { summary: 'Add provider shift window', responses: { '201': { description: 'Created' } } },
      },
      '/api/v1/providers/{id}/slots': {
        get: { summary: 'Compute available & booked slots for a date (?date=YYYY-MM-DD)', responses: { '200': { description: 'Slot grid' } } },
      },
      '/api/v1/patients': {
        get: { summary: 'List authorized patients (paginated, role-scoped)', responses: { '200': { description: 'Patient page' } } },
        post: { summary: 'Register synthetic patient', responses: { '201': { description: 'Created' }, '403': { description: 'Forbidden' } } },
      },
      '/api/v1/patients/{id}': {
        get: { summary: 'Get patient record (RBAC + consent + anti-IDOR enforced)', responses: { '200': { description: 'Patient detail' }, '403': { description: 'Forbidden or consent revoked' }, '404': { description: 'Not found' } } },
        patch: { summary: 'Update patient demographics/allergies (auto re-indexes RAG)', responses: { '200': { description: 'Updated' } } },
      },
      '/api/v1/analytics/summary': { get: { summary: 'Proxied FastAPI clinical overview analytics (with graceful fallback)', responses: { '200': { description: 'Overview' } } } },
      '/api/v1/analytics/utilization': { get: { summary: 'Appointment utilization by department', responses: { '200': { description: 'Utilization' } } } },
      '/api/v1/analytics/turnaround': { get: { summary: 'Lab turnaround report & DLQ count', responses: { '200': { description: 'Turnaround' } } } },
      '/api/v1/analytics/population': { get: { summary: 'Synthetic population age bands & flag distribution', responses: { '200': { description: 'Population summary' } } } },
      '/api/v1/notifications': {
        get: { summary: 'List notification outbox items', responses: { '200': { description: 'Outbox' } } },
        post: { summary: 'Enqueue consent-checked email/SMS notification', responses: { '201': { description: 'Queued' }, '403': { description: 'Consent revoked' } } },
      },
      '/api/v1/notifications/process': { post: { summary: 'Process retry-safe notification outbox (admin)', responses: { '200': { description: 'Batch stats' } } } },
      '/api/v1/mcp/audits': { get: { summary: 'List MCP tool execution audits (admin)', responses: { '200': { description: 'Audits' } } } },
      '/api/v1/ai/feedback': {
        get: { summary: 'List user feedback & corrections (admin)', responses: { '200': { description: 'Feedback list' } } },
        post: { summary: 'Submit user thumbs up/down feedback & correction', responses: { '201': { description: 'Recorded' } } },
      },
      '/api/v1/appointments': {
        get: { summary: 'List authorized appointments', responses: { '200': { description: 'Appointments' } } },
        post: {
          summary: 'Book conflict-free appointment (supports Idempotency-Key)',
          parameters: [{ name: 'Idempotency-Key', in: 'header', schema: { type: 'string' } }],
          responses: { '201': { description: 'Booked' }, '409': { description: 'Overlapping slot conflict' } },
        },
      },
      '/api/v1/appointments/{id}/status': {
        patch: { summary: 'Transition appointment status (cancelling auto-promotes waitlist)', responses: { '200': { description: 'Updated' }, '409': { description: 'Invalid transition' } } },
      },
      '/api/v1/waitlist': {
        get: { summary: 'List waitlist entries', responses: { '200': { description: 'Waitlist' } } },
        post: { summary: 'Add patient to provider waitlist', responses: { '201': { description: 'Created' } } },
      },
      '/api/v1/encounters': {
        get: { summary: 'List authorized encounters', responses: { '200': { description: 'Encounters' } } },
        post: { summary: 'Create clinical encounter', responses: { '201': { description: 'Created' } } },
      },
      '/api/v1/encounters/{id}/diagnoses': {
        post: { summary: 'Record ICD-10 diagnosis for an encounter', responses: { '201': { description: 'Created' } } },
      },
      '/api/v1/prescriptions': {
        get: { summary: 'List authorized prescriptions', responses: { '200': { description: 'Prescriptions' } } },
        post: { summary: 'Order prescription (with allergy cross-check)', responses: { '201': { description: 'Created' } } },
      },
      '/api/v1/lab/orders': {
        get: { summary: 'List laboratory orders', responses: { '200': { description: 'Lab orders' } } },
        post: { summary: 'Create laboratory order', responses: { '201': { description: 'Created' } } },
      },
      '/api/v1/lab/orders/{id}/results': {
        post: { summary: 'Submit & verify lab result (unit & reference range validation)', responses: { '201': { description: 'Result verified' }, '400': { description: 'Missing/invalid data' } } },
      },
      '/api/v1/billing/invoices': {
        get: { summary: 'List invoices', responses: { '200': { description: 'Invoices' } } },
        post: { summary: 'Create invoice', responses: { '201': { description: 'Created' } } },
      },
      '/api/v1/billing/invoices/{id}/payments': {
        post: { summary: 'Record idempotent sandbox payment', responses: { '201': { description: 'Payment recorded' } } },
      },
      '/api/v1/consents/{patientId}': {
        get: { summary: 'View patient consent scopes', responses: { '200': { description: 'Consents' } } },
        put: { summary: 'Grant or revoke patient consent scope (enforced immediately across API & AI RAG)', responses: { '200': { description: 'Updated' } } },
      },
      '/api/v1/audit-logs': { get: { summary: 'Query append-only audit logs (admin only)', responses: { '200': { description: 'Audit logs' } } } },
      '/api/v1/fhir/mock/{resourceType}/{id}': { get: { summary: 'Local FHIR R4 mock resource endpoint', responses: { '200': { description: 'FHIR R4 resource' } } } },
      '/api/v1/fhir/sync/{resourceType}/{id}': { post: { summary: 'Sync local entity to FHIR mock (consent-checked)', responses: { '200': { description: 'Synced' } } } },
      '/api/v1/fhir/webhook': { post: { summary: 'HMAC-verified FHIR webhook receiver', security: [], responses: { '200': { description: 'Accepted' }, '401': { description: 'Invalid signature' } } } },
      '/api/v1/ai/chat': { post: { summary: 'Grounded RAG + LLM operations assistant (non-streaming JSON)', responses: { '200': { description: 'AI response with citations' }, '503': { description: 'AI disabled/degraded' } } } },
      '/api/v1/ai/chat/stream': { post: { summary: 'Grounded RAG + LLM assistant with SSE progressive streaming', responses: { '200': { description: 'text/event-stream' } } } },
      '/api/v1/ai/documents': {
        get: { summary: 'List indexed RAG documents (admin)', responses: { '200': { description: 'Documents' } } },
        post: { summary: 'Ingest/re-index a knowledge document', responses: { '201': { description: 'Indexed' } } },
      },
      '/api/v1/ai/documents/{id}/revoke': { post: { summary: 'Revoke document from retrieval immediately', responses: { '200': { description: 'Revoked' } } } },
      '/api/v1/ai/prompts': { get: { summary: 'Inspect prompt registry & rollback versions', responses: { '200': { description: 'Prompt registry' } } } },
      '/api/v1/mcp/tools': { get: { summary: 'List allowlisted MCP tools & JSON schemas', responses: { '200': { description: 'MCP tool definitions' } } } },
      '/api/v1/mcp/invoke': { post: { summary: 'Invoke an allowlisted MCP tool with validation & RBAC', responses: { '200': { description: 'Result or approval required' } } } },
      '/api/v1/agent/runs': {
        get: { summary: 'List agent runs and checkpoints', responses: { '200': { description: 'Runs' } } },
        post: { summary: 'Start bounded stateful agentic workflow', responses: { '201': { description: 'Run state' } } },
      },
      '/api/v1/agent/approvals': { get: { summary: 'List pending/decided HITL approvals', responses: { '200': { description: 'Approvals' } } } },
      '/api/v1/agent/approvals/{id}/decision': { post: { summary: 'Approve or reject a proposed agent write action', responses: { '200': { description: 'Decision processed' } } } },
      '/api/v1/admin/incidents': { post: { summary: 'Toggle controlled incident simulation flags (Assessment 15)', responses: { '200': { description: 'Updated flags' } } } },
    },
    'x-medicore-mcp-tools': MCP_TOOLS,
  };
}
