import type { Pool, PoolClient } from 'pg';

export type StoredResponse = {
  requestHash: string;
  responseStatus: number;
  responseBody: unknown;
};

export type NewIdempotencyKey = StoredResponse & {
  key: string;
  appointmentId: string;
};

export interface IdempotencyRepository {
  // Runs on the pool, outside any booking transaction.
  find(pool: Pool, key: string): Promise<StoredResponse | undefined>;
  insert(client: PoolClient, row: NewIdempotencyKey): Promise<void>;
}

export const idempotencyRepository: IdempotencyRepository = {
  async find(pool, key) {
    const result = await pool.query<{ request_hash: string; response_status: number; response_body: unknown }>(
      'SELECT request_hash, response_status, response_body FROM idempotency_key WHERE key = $1',
      [key],
    );
    const row = result.rows[0];
    return (
      row && {
        requestHash: row.request_hash,
        responseStatus: row.response_status,
        responseBody: row.response_body,
      }
    );
  },

  async insert(client, row) {
    await client.query(
      `INSERT INTO idempotency_key (key, request_hash, appointment_id, response_status, response_body)
      VALUES ($1, $2, $3, $4, $5)`,
      [row.key, row.requestHash, row.appointmentId, row.responseStatus, JSON.stringify(row.responseBody)],
    );
  },
};
