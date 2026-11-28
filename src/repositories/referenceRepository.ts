import type { PoolClient } from 'pg';

export type CustomerRecord = { id: string };
export type VehicleRecord = { id: string; customerId: string };
export type DealershipRecord = { id: string };
export type ServiceTypeRecord = { id: string; durationMinutes: number; qualificationId: string };

export interface ReferenceRepository {
  findCustomer(client: PoolClient, id: string): Promise<CustomerRecord | undefined>;
  findVehicle(client: PoolClient, id: string): Promise<VehicleRecord | undefined>;
  findDealership(client: PoolClient, id: string): Promise<DealershipRecord | undefined>;
  findServiceType(client: PoolClient, id: string): Promise<ServiceTypeRecord | undefined>;
}

export const referenceRepository: ReferenceRepository = {
  async findCustomer(client, id) {
    const result = await client.query<{ id: string }>('SELECT id FROM customer WHERE id = $1', [id]);
    return result.rows[0];
  },

  async findVehicle(client, id) {
    const result = await client.query<{ id: string; customer_id: string }>(
      'SELECT id, customer_id FROM vehicle WHERE id = $1',
      [id],
    );
    const row = result.rows[0];
    return row && { id: row.id, customerId: row.customer_id };
  },

  async findDealership(client, id) {
    const result = await client.query<{ id: string }>('SELECT id FROM dealership WHERE id = $1', [id]);
    return result.rows[0];
  },

  async findServiceType(client, id) {
    const result = await client.query<{ id: string; duration_minutes: number; qualification_id: string }>(
      'SELECT id, duration_minutes, qualification_id FROM service_type WHERE id = $1',
      [id],
    );
    const row = result.rows[0];
    return (
      row && {
        id: row.id,
        durationMinutes: row.duration_minutes,
        qualificationId: row.qualification_id,
      }
    );
  },
};
