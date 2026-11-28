import { Client } from 'pg';

export const TEST_DATABASE_URL = 'postgres://scheduler:scheduler@localhost:5432/scheduler_test';
export const TEST_DATABASE_NAME = 'scheduler_test';

export async function assertTestDatabaseReachable(): Promise<void> {
  const client = new Client({ connectionString: TEST_DATABASE_URL, connectionTimeoutMillis: 3000 });
  try {
    await client.connect();
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Cannot connect to ${TEST_DATABASE_NAME} on localhost:5432 (${reason}). ` +
        'Start Postgres with `docker compose up -d postgres`, then run `npm test` again.',
    );
  }
  try {
    const { rows } = await client.query<{ name: string }>('SELECT current_database() AS name');
    if (rows[0].name !== TEST_DATABASE_NAME) {
      throw new Error(`Integration tests must run against ${TEST_DATABASE_NAME}, not ${rows[0].name}`);
    }
  } finally {
    await client.end();
  }
}
