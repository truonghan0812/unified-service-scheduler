import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';

export async function seed(databaseUrl: string): Promise<void> {
  const sqlPath = path.resolve(__dirname, '../../db/seed.sql');
  const sql = readFileSync(sqlPath, 'utf8');
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query('COMMIT');
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // The original error is the one reported.
      }
      throw err;
    }
  } finally {
    await client.end();
  }
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (databaseUrl === undefined || databaseUrl.trim() === '') {
    throw new Error('Missing required environment variable DATABASE_URL');
  }
  await seed(databaseUrl);
}

if (require.main === module) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : 'Seed failed';
    process.stderr.write(`${message}\n`);
    process.exit(1);
  });
}
