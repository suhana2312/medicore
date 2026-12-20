import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_ENV: z.enum(['local', 'staging', 'production', 'test']).default('local'),
  TENANT_DEFAULT_ID: z.string().min(1).default('tenant-medicore-main'),
  API_PORT: z.coerce.number().int().positive().default(4000),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  DATABASE_DRIVER: z.enum(['postgres', 'memory']).default('memory'),
  DATABASE_URL: z.string().optional(),
  PG_POOL_MAX: z.coerce.number().int().min(1).max(50).default(15),
  PG_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(500).max(60000).default(8000),
  JWT_ACCESS_SECRET: z.string().min(16).default('medicore-dev-access-secret-change-in-production-32b'),
  JWT_REFRESH_SECRET: z.string().min(16).default('medicore-dev-refresh-secret-change-in-production-32b'),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL_DAYS: z.coerce.number().int().min(1).max(30).default(7),
  ANALYTICS_SERVICE_URL: z.string().default('http://localhost:8000'),
  ANALYTICS_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(5000),
  FHIR_MODE: z.enum(['local_mock', 'external']).default('local_mock'),
  FHIR_BASE_URL: z.string().optional(),
  FHIR_WEBHOOK_SECRET: z.string().default('medicore-dev-fhir-webhook-secret'),
  FHIR_TIMEOUT_MS: z.coerce.number().int().min(500).max(20000).default(4000),
  AI_ENABLED: z.string().transform((v) => v !== 'false' && v !== '0').default('true'),
  AI_PROVIDER: z.enum(['mock', 'openai_compatible']).default('mock'),
  OPENAI_API_BASE_URL: z.string().default('https://api.openai.com/v1'),
  OPENAI_API_KEY: z.string().optional(),
  LLM_MODEL: z.string().default('gpt-4o-mini'),
  LLM_TIMEOUT_MS: z.coerce.number().int().min(500).max(60000).default(10000),
  LLM_MAX_TOKENS: z.coerce.number().int().min(64).max(4096).default(800),
  LLM_MAX_RETRIES: z.coerce.number().int().min(0).max(4).default(2),
  AI_ACTIVE_PROMPT_VERSION: z.string().default('v1.1.0'),
  AI_COST_BUDGET_USD_DAILY: z.coerce.number().positive().default(5.0),
  AGENT_MAX_STEPS: z.coerce.number().int().min(1).max(12).default(6),
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(overrides: Partial<Record<string, string>> = {}): AppConfig {
  const merged = { ...process.env, ...overrides };
  if (!merged.API_PORT && merged.PORT) merged.API_PORT = merged.PORT;
  const parsed = envSchema.safeParse(merged);
  if (!parsed.success) {
    throw new Error(`Invalid environment configuration: ${parsed.error.message}`);
  }
  if (parsed.data.APP_ENV === 'production') {
    if (parsed.data.JWT_ACCESS_SECRET.includes('dev-access') || parsed.data.JWT_REFRESH_SECRET.includes('dev-refresh')) {
      throw new Error('Production environment cannot use default development JWT secrets.');
    }
  }
  return parsed.data;
}
