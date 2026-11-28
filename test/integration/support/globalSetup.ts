import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { seed } from '../../../src/db/seed';
import { TEST_DATABASE_URL, assertTestDatabaseReachable } from './database';

const ROOT = path.resolve(__dirname, '../../..');

export default async function globalSetup(): Promise<void> {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  await assertTestDatabaseReachable();
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules/node-pg-migrate/bin/node-pg-migrate.js'),
      'up',
      '-m',
      'migrations',
      '--no-check-order',
    ],
    { cwd: ROOT, env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL }, stdio: 'pipe' },
  );
  await seed(TEST_DATABASE_URL);
}
