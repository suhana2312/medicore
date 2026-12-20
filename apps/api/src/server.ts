import { createApp } from './app.js';

const { app, config, logger, pg } = createApp();

const server = app.listen(config.API_PORT, () => {
  logger.info('medicore_api_started', {
    port: config.API_PORT,
    env: config.APP_ENV,
    dbDriver: config.DATABASE_DRIVER,
    aiEnabled: config.AI_ENABLED,
    aiProvider: config.AI_PROVIDER,
    fhirMode: config.FHIR_MODE,
  });
});

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('medicore_api_shutting_down', { signal });
  server.close(async () => {
    if (pg) {
      await pg.close().catch(() => {});
    }
    logger.info('medicore_api_stopped', { signal });
    process.exit(0);
  });
  setTimeout(() => {
    process.exit(1);
  }, 10_000).unref();
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
