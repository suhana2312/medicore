import crypto from 'node:crypto';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    Object.setPrototypeOf(this, AppError.prototype);
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('hex');
}

export function uuid(): string {
  return crypto.randomUUID();
}

export function hmacSha256(payload: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

export function safeEqualHex(a: string, b: string): boolean {
  try {
    const ba = Buffer.from(a, 'hex');
    const bb = Buffer.from(b, 'hex');
    if (ba.length !== bb.length) return false;
    return crypto.timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

// Redact common secret/PHI tokens before structured logging
export function redactForLog(value: unknown): unknown {
  if (value == null) return value;
  if (typeof value === 'string') {
    return value
      .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
      .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[EMAIL]')
      .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[SSN]')
      .replace(/\b\+?\d[\d\s\-()]{8,}\d\b/g, '[PHONE]');
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactForLog(item));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/password|token|secret|authorization|apikey|api_key|ssn/i.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactForLog(v);
      }
    }
    return out;
  }
  return value;
}

export interface LogEntry {
  timestamp: string;
  level: 'debug' | 'info' | 'warn' | 'error';
  message: string;
  service: string;
  correlationId?: string;
  [key: string]: unknown;
}

export class StructuredLogger {
  private readonly levels = { debug: 10, info: 20, warn: 30, error: 40 };
  constructor(private readonly minLevel: 'debug' | 'info' | 'warn' | 'error' = 'info') {}

  private emit(level: LogEntry['level'], message: string, meta: Record<string, unknown> = {}): void {
    if (this.levels[level] < this.levels[this.minLevel]) return;
    if (process.env.NODE_ENV === 'test' && level !== 'error') return;
    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      service: 'medicore-api',
      message,
      ...(redactForLog(meta) as Record<string, unknown>),
    };
    process.stdout.write(`${JSON.stringify(entry)}\n`);
  }

  debug(msg: string, meta?: Record<string, unknown>) { this.emit('debug', msg, meta); }
  info(msg: string, meta?: Record<string, unknown>) { this.emit('info', msg, meta); }
  warn(msg: string, meta?: Record<string, unknown>) { this.emit('warn', msg, meta); }
  error(msg: string, meta?: Record<string, unknown>) { this.emit('error', msg, meta); }
}

// Lightweight Prometheus-style metrics registry
export class MetricsRegistry {
  public httpRequestsTotal = new Map<string, number>();
  public httpDurationMsSum = 0;
  public httpDurationCount = 0;
  public aiRequestsTotal = new Map<string, number>();
  public aiTokensInput = 0;
  public aiTokensOutput = 0;
  public aiCostUsd = 0;
  public aiFallbackTotal = 0;
  public mcpToolCallsTotal = new Map<string, number>();
  public appointmentsConflictTotal = 0;
  public authDeniedTotal = 0;
  public queueDepth = 0;

  incHttp(method: string, route: string, status: number, durationMs: number): void {
    const key = `${method}|${route}|${status}`;
    this.httpRequestsTotal.set(key, (this.httpRequestsTotal.get(key) ?? 0) + 1);
    this.httpDurationMsSum += durationMs;
    this.httpDurationCount += 1;
  }

  incAi(status: string, inputTokens: number, outputTokens: number, costUsd: number, fallback: boolean): void {
    this.aiRequestsTotal.set(status, (this.aiRequestsTotal.get(status) ?? 0) + 1);
    this.aiTokensInput += inputTokens;
    this.aiTokensOutput += outputTokens;
    this.aiCostUsd += costUsd;
    if (fallback) this.aiFallbackTotal += 1;
  }

  incTool(name: string, status: string): void {
    const key = `${name}|${status}`;
    this.mcpToolCallsTotal.set(key, (this.mcpToolCallsTotal.get(key) ?? 0) + 1);
  }

  toPrometheusText(): string {
    const lines: string[] = [
      '# HELP medicore_http_requests_total Total HTTP requests processed',
      '# TYPE medicore_http_requests_total counter',
    ];
    for (const [k, v] of this.httpRequestsTotal.entries()) {
      const [method, route, status] = k.split('|');
      lines.push(`medicore_http_requests_total{method="${method}",route="${route}",status="${status}"} ${v}`);
    }
    const avgMs = this.httpDurationCount ? (this.httpDurationMsSum / this.httpDurationCount).toFixed(2) : '0';
    lines.push('# HELP medicore_http_duration_avg_ms Average HTTP latency in ms');
    lines.push(`medicore_http_duration_avg_ms ${avgMs}`);
    lines.push('# HELP medicore_appointment_conflicts_total Prevented overlapping appointments');
    lines.push(`medicore_appointment_conflicts_total ${this.appointmentsConflictTotal}`);
    lines.push('# HELP medicore_auth_denied_total Denied RBAC/IDOR/consent attempts');
    lines.push(`medicore_auth_denied_total ${this.authDeniedTotal}`);
    lines.push('# HELP medicore_queue_depth Current pending notification queue depth');
    lines.push(`medicore_queue_depth ${this.queueDepth}`);
    lines.push('# HELP medicore_ai_tokens_input_total Total AI input tokens');
    lines.push(`medicore_ai_tokens_input_total ${this.aiTokensInput}`);
    lines.push('# HELP medicore_ai_tokens_output_total Total AI output tokens');
    lines.push(`medicore_ai_tokens_output_total ${this.aiTokensOutput}`);
    lines.push('# HELP medicore_ai_cost_usd_total Estimated cumulative AI cost in USD');
    lines.push(`medicore_ai_cost_usd_total ${this.aiCostUsd.toFixed(6)}`);
    lines.push('# HELP medicore_ai_fallback_total AI fallback/degradation count');
    lines.push(`medicore_ai_fallback_total ${this.aiFallbackTotal}`);
    for (const [k, v] of this.aiRequestsTotal.entries()) {
      lines.push(`medicore_ai_requests_total{status="${k}"} ${v}`);
    }
    for (const [k, v] of this.mcpToolCallsTotal.entries()) {
      const [tool, status] = k.split('|');
      lines.push(`medicore_mcp_tool_calls_total{tool="${tool}",status="${status}"} ${v}`);
    }
    return `${lines.join('\n')}\n`;
  }
}
