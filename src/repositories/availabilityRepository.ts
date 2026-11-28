import type { PoolClient } from 'pg';

export interface AvailabilityRepository {
  findFreeBays(client: PoolClient, dealershipId: string, start: Date, end: Date): Promise<string[]>;
  findFreeTechnicians(
    client: PoolClient,
    dealershipId: string,
    qualificationId: string,
    start: Date,
    end: Date,
  ): Promise<string[]>;
}

export const availabilityRepository: AvailabilityRepository = {
  async findFreeBays(client, dealershipId, start, end) {
    const result = await client.query<{ id: string }>(
      `SELECT b.id
      FROM bay b
      WHERE b.dealership_id = $1
        AND NOT EXISTS (
          SELECT 1
          FROM appointment a
          WHERE a.bay_id = b.id
            AND a.status = 'CONFIRMED'
            AND tstzrange(a.start_at, a.end_at) && tstzrange($2::timestamptz, $3::timestamptz, '[)')
        )
      ORDER BY b.id`,
      [dealershipId, start, end],
    );
    return result.rows.map((row) => row.id);
  },

  async findFreeTechnicians(client, dealershipId, qualificationId, start, end) {
    const result = await client.query<{ id: string }>(
      `SELECT t.id
      FROM technician t
      JOIN technician_qualification tq
        ON tq.technician_id = t.id AND tq.qualification_id = $2
      WHERE t.dealership_id = $1
        AND NOT EXISTS (
          SELECT 1
          FROM appointment a
          WHERE a.technician_id = t.id
            AND a.status = 'CONFIRMED'
            AND tstzrange(a.start_at, a.end_at) && tstzrange($3::timestamptz, $4::timestamptz, '[)')
        )
      ORDER BY t.id`,
      [dealershipId, qualificationId, start, end],
    );
    return result.rows.map((row) => row.id);
  },
};
