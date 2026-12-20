import pg from 'pg';
import type { AppConfig } from '../config.js';

export interface DbHealth {
  driver: 'postgres' | 'memory';
  connected: boolean;
  latencyMs: number;
  error?: string;
}

export class PostgresAdapter {
  public readonly pool: pg.Pool;

  constructor(config: AppConfig) {
    if (!config.DATABASE_URL) {
      throw new Error('DATABASE_URL is required when DATABASE_DRIVER=postgres');
    }
    this.pool = new pg.Pool({
      connectionString: config.DATABASE_URL,
      max: config.PG_POOL_MAX,
      statement_timeout: config.PG_STATEMENT_TIMEOUT_MS,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });
  }

  async checkHealth(): Promise<DbHealth> {
    const start = Date.now();
    try {
      await this.pool.query('SELECT 1');
      return { driver: 'postgres', connected: true, latencyMs: Date.now() - start };
    } catch (err) {
      return {
        driver: 'postgres',
        connected: false,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : 'Database connection error',
      };
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
