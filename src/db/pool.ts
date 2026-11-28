import { Pool, type PoolClient } from 'pg';
import type { Logger } from 'pino';
import type { Config } from '../config';
import { mapDatabaseError } from './databaseError';

export function createPool(config: Config, logger: Logger): Pool {
  const pool = new Pool({
    connectionString: config.databaseUrl,
    max: config.poolMax,
    connectionTimeoutMillis: config.connectionTimeoutMs,
    statement_timeout: config.statementTimeoutMs,
  });

  pool.on('error', (err) => {
    logger.error({ err }, 'idle database client failed');
  });

  return pool;
}

export async function withTransaction<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await connect(pool);
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // The original error is the one the caller handles.
    }
    throw mapDatabaseError(err);
  } finally {
    client.release();
  }
}

async function connect(pool: Pool): Promise<PoolClient> {
  try {
    return await pool.connect();
  } catch (err) {
    throw mapDatabaseError(err);
  }
}
