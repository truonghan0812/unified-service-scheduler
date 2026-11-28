import pino from 'pino';
import { createApp } from './app';
import { loadConfig } from './config';
import { createPool } from './db/pool';

function main(): void {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid configuration';
    process.stderr.write(`${message}\n`);
    process.exit(1);
  }

  const logger = pino({ level: config.logLevel });
  const pool = createPool(config, logger);
  const app = createApp(config, pool, logger);

  app.listen(config.port, () => {
    logger.info({ port: config.port }, 'listening');
  });
}

main();
