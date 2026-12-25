import 'dotenv/config';
import { loadAndValidateEnv } from './env.ts';
import { logger } from './logger.ts';
import { executionQueue } from './queue.ts';
import { scheduler } from './scheduler.ts';
import { db } from './storage.ts';

async function startWorker() {
  const env = loadAndValidateEnv();

  if (!env.REDIS_URL) {
    throw new Error('REDIS_URL is required to start the dedicated FlowPilot worker process.');
  }

  await db.initialize(env);
  await executionQueue.initialize(env, true);
  scheduler.hydrateSchedulesFromStore();

  logger.info('FlowPilot standalone worker online', {
    storageMode: db.getStorageMode(),
    concurrency: env.QUEUE_CONCURRENCY,
    activeSchedules: scheduler.getActiveScheduleCount(),
  });

  const shutdown = async (signal: string) => {
    logger.info('Worker shutting down gracefully', { signal });
    scheduler.stopAllSchedules();
    await executionQueue.close();
    await db.close();
    process.exit(0);
  };

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
}

startWorker().catch((err) => {
  logger.error('Worker fatal startup error', { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
