import type { PoolClient } from 'pg';

export type AppointmentStatus = 'CONFIRMED' | 'CANCELLED';

export type AppointmentRecord = {
  id: string;
  customerId: string;
  vehicleId: string;
  dealershipId: string;
  serviceTypeId: string;
  bayId: string;
  technicianId: string;
  startAt: Date;
  endAt: Date;
  status: AppointmentStatus;
  createdAt: Date;
};

export type NewAppointment = Omit<AppointmentRecord, 'status' | 'createdAt'>;

export interface AppointmentRepository {
  insert(client: PoolClient, appointment: NewAppointment): Promise<AppointmentRecord>;
  cancelIfConfirmed(client: PoolClient, id: string, customerId: string): Promise<AppointmentRecord | undefined>;
  findByIdAndCustomer(client: PoolClient, id: string, customerId: string): Promise<AppointmentRecord | undefined>;
}

type AppointmentRow = {
  id: string;
  customer_id: string;
  vehicle_id: string;
  dealership_id: string;
  service_type_id: string;
  bay_id: string;
  technician_id: string;
  start_at: Date;
  end_at: Date;
  status: AppointmentStatus;
  created_at: Date;
};

const COLUMNS = `id, customer_id, vehicle_id, dealership_id, service_type_id,
  bay_id, technician_id, start_at, end_at, status, created_at`;

export const appointmentRepository: AppointmentRepository = {
  async insert(client, appointment) {
    const result = await client.query<AppointmentRow>(
      `INSERT INTO appointment (id, customer_id, vehicle_id, dealership_id, service_type_id,
        bay_id, technician_id, start_at, end_at, status)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'CONFIRMED')
      RETURNING ${COLUMNS}`,
      [
        appointment.id,
        appointment.customerId,
        appointment.vehicleId,
        appointment.dealershipId,
        appointment.serviceTypeId,
        appointment.bayId,
        appointment.technicianId,
        appointment.startAt,
        appointment.endAt,
      ],
    );
    return toRecord(result.rows[0]);
  },

  async cancelIfConfirmed(client, id, customerId) {
    const result = await client.query<AppointmentRow>(
      `UPDATE appointment
      SET status = 'CANCELLED'
      WHERE id = $1 AND customer_id = $2 AND status = 'CONFIRMED'
      RETURNING ${COLUMNS}`,
      [id, customerId],
    );
    const row = result.rows[0];
    return row && toRecord(row);
  },

  async findByIdAndCustomer(client, id, customerId) {
    const result = await client.query<AppointmentRow>(
      `SELECT ${COLUMNS}
      FROM appointment
      WHERE id = $1 AND customer_id = $2`,
      [id, customerId],
    );
    const row = result.rows[0];
    return row && toRecord(row);
  },
};

function toRecord(row: AppointmentRow): AppointmentRecord {
  return {
    id: row.id,
    customerId: row.customer_id,
    vehicleId: row.vehicle_id,
    dealershipId: row.dealership_id,
    serviceTypeId: row.service_type_id,
    bayId: row.bay_id,
    technicianId: row.technician_id,
    startAt: row.start_at,
    endAt: row.end_at,
    status: row.status,
    createdAt: row.created_at,
  };
}
