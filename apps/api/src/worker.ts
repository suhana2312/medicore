/**
 * MediCore Background Notification Worker (Assessment 09 & Reliability)
 * Retry-safe, idempotent worker processing notifications_outbox with bounded
 * retries, dead-letter tracking, and graceful shutdown.
 * In production/Docker with REDIS_URL, swap queue trigger for BullMQ worker.
 */
import { loadConfig } from './config.js';
import { StructuredLogger } from './lib.js';
import { MemoryHospitalStore } from './store/memoryStore.js';
import { processNotificationOutbox } from './services/workflow.js';

const config = loadConfig();
const logger = new StructuredLogger(config.LOG_LEVEL);
const store = new MemoryHospitalStore();

logger.info('medicore_worker_started', {
  env: config.APP_ENV,
  pollIntervalMs: 5000,
  mode: process.env.REDIS_URL ? 'redis_configured_fallback_outbox' : 'in_process_outbox',
});

const timer = setInterval(() => {
  const result = processNotificationOutbox(store, 3);
  if (result.processed > 0 || result.deadLettered > 0) {
    logger.info('outbox_batch_processed', result);
  }
}, 5000);

let stopping = false;
function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  clearInterval(timer);
  logger.info('medicore_worker_stopped', { signal });
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
