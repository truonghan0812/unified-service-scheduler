import { createServer, type Server } from 'node:http';
import type { Pool } from 'pg';
import pino from 'pino';
import request from 'supertest';
import { createApp } from '../../../src/app';
import { loadConfig } from '../../../src/config';
import { createPool } from '../../../src/db/pool';
import { TEST_DATABASE_NAME, TEST_DATABASE_URL } from './database';

export const IDS = {
  dealershipA: '10000000-0000-4000-8000-000000000001',
  dealershipB: '10000000-0000-4000-8000-000000000002',
  bayA1: '20000000-0000-4000-8000-000000000001',
  bayA2: '20000000-0000-4000-8000-000000000002',
  bayB1: '20000000-0000-4000-8000-000000000003',
  technicianAOil: '30000000-0000-4000-8000-000000000001',
  technicianABrakes: '30000000-0000-4000-8000-000000000002',
  technicianBOil: '30000000-0000-4000-8000-000000000003',
  oil: '50000000-0000-4000-8000-000000000001',
  brakes: '50000000-0000-4000-8000-000000000002',
  customer1: '60000000-0000-4000-8000-000000000001',
  customer2: '60000000-0000-4000-8000-000000000002',
  vehicle1: '70000000-0000-4000-8000-000000000001',
  vehicle2: '70000000-0000-4000-8000-000000000002',
  vehicle3: '70000000-0000-4000-8000-000000000003',
} as const;

export const DAY = '2026-11-28';

export type BookingBody = {
  customerId: string;
  vehicleId: string;
  dealershipId: string;
  serviceTypeId: string;
  startAt: string;
  [extra: string]: unknown;
};

export function bookingBody(overrides: Partial<BookingBody> = {}): BookingBody {
  return {
    customerId: IDS.customer1,
    vehicleId: IDS.vehicle1,
    dealershipId: IDS.dealershipA,
    serviceTypeId: IDS.oil,
    startAt: `${DAY}T09:00:00.000Z`,
    ...overrides,
  };
}

export type TestContext = {
  pool: Pool;
  server: Server;
  book(key: string, body: BookingBody): request.Test;
  get(id: string, customerId: string): request.Test;
  cancel(id: string, customerId: string): request.Test;
  counts(): Promise<{ appointments: number; confirmed: number; keys: number }>;
  status(id: string): Promise<string | undefined>;
  hasKey(key: string): Promise<boolean>;
};

async function truncate(pool: Pool): Promise<void> {
  await pool.query('TRUNCATE idempotency_key, appointment');
}

export function useTestApp(): TestContext {
  const ctx = {
    book: (key, body) => request(ctx.server).post('/appointments').set('Idempotency-Key', key).send(body),
    get: (id, customerId) => request(ctx.server).get(`/appointments/${id}`).set('X-Customer-Id', customerId),
    cancel: (id, customerId) =>
      request(ctx.server).post(`/appointments/${id}/cancel`).set('X-Customer-Id', customerId),
    async counts() {
      const { rows } = await ctx.pool.query<{ appointments: number; confirmed: number; keys: number }>(
        `SELECT (SELECT count(*) FROM appointment)::int AS appointments,
               (SELECT count(*) FROM appointment WHERE status = 'CONFIRMED')::int AS confirmed,
               (SELECT count(*) FROM idempotency_key)::int AS keys`,
      );
      return rows[0];
    },
    async status(id) {
      const { rows } = await ctx.pool.query<{ status: string }>('SELECT status FROM appointment WHERE id = $1', [id]);
      return rows[0]?.status;
    },
    async hasKey(key) {
      const { rowCount } = await ctx.pool.query('SELECT 1 FROM idempotency_key WHERE key = $1', [key]);
      return rowCount === 1;
    },
  } as TestContext;

  beforeAll(async () => {
    const config = loadConfig({ DATABASE_URL: TEST_DATABASE_URL, LOG_LEVEL: 'silent' });
    const logger = pino({ level: 'silent' });
    ctx.pool = createPool(config, logger);
    const { rows } = await ctx.pool.query<{ name: string }>('SELECT current_database() AS name');
    if (rows[0].name !== TEST_DATABASE_NAME) {
      throw new Error(`Integration tests must run against ${TEST_DATABASE_NAME}, not ${rows[0].name}`);
    }
    ctx.server = createServer(createApp(config, ctx.pool, logger));
    await new Promise<void>((resolve) => ctx.server.listen(0, '127.0.0.1', resolve));
  });

  beforeEach(async () => {
    await truncate(ctx.pool);
  });

  afterAll(async () => {
    if (ctx.pool === undefined) {
      return;
    }
    await truncate(ctx.pool);
    await new Promise<void>((resolve) => (ctx.server ? ctx.server.close(() => resolve()) : resolve()));
    await ctx.pool.end();
  });

  return ctx;
}
