/**
 * MediCore PostgreSQL Migration Runner (Assessment 03)
 * Usage: DATABASE_URL=postgresql://... npm run db:migrate
 * Applies 001_core_clinical_schema.sql, 002_ai_pgvector_and_agent_schema.sql,
 * and optional seed SQL inside explicit transactions with schema_migrations tracking.
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

async function runMigrations() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) {
    throw new Error('DATABASE_URL environment variable is required to run PostgreSQL migrations.');
  }
  const client = new pg.Client({ connectionString: dbUrl });
  await client.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const migrationsDir = path.resolve(process.cwd(), '../../db/migrations');
    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql') && !f.endsWith('.down.sql'))
      .sort();

    for (const file of files) {
      const check = await client.query('SELECT 1 FROM schema_migrations WHERE filename = $1', [file]);
      if (check.rowCount && check.rowCount > 0) {
        console.log(`[skip] ${file} already applied`);
        continue;
      }
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
        await client.query('COMMIT');
        console.log(`[applied] ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }

    if (process.argv.includes('--seed')) {
      const seedFile = path.resolve(process.cwd(), '../../db/seeds/001_synthetic_hospital_data.sql');
      await client.query(fs.readFileSync(seedFile, 'utf8'));
      console.log('[seeded] 001_synthetic_hospital_data.sql');
    }
  } finally {
    await client.end();
  }
}

runMigrations().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
