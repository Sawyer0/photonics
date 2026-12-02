import { loadConfig } from './config.js';
import { createServerRuntime } from './bootstrap/server-runtime.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const { app, db, logger, timerScheduler } = await createServerRuntime(config);

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'server_shutting_down');
    timerScheduler.stop();
    await app.close();
    await db.close();
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  await app.listen({ port: config.PORT, host: '0.0.0.0' });
  timerScheduler.start();
  logger.info({ port: config.PORT }, 'server_listening');
}

void main();
