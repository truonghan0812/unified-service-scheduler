import type { Pool, PoolClient } from 'pg';
import pino, { type Logger } from 'pino';
import { BookingService, type BookCommand, type BookingServiceDeps } from '../../../src/booking/bookingService';
import { withTransaction } from '../../../src/db/pool';
import { requestHash } from '../../../src/domain/hash';
import type { AppointmentRecord, NewAppointment } from '../../../src/repositories/appointmentRepository';
import type { NewIdempotencyKey, StoredResponse } from '../../../src/repositories/idempotencyRepository';

export const BAY_OVERLAP = 'appointment_no_bay_overlap';
export const TECHNICIAN_OVERLAP = 'appointment_no_technician_overlap';
export const VEHICLE_OVERLAP = 'appointment_no_vehicle_overlap';

export function pgFailure(code: string, constraint?: string): Error {
  return Object.assign(new Error(`simulated ${code}`), { code, ...(constraint && { constraint }) });
}

type Resource = { id: string; dealershipId: string };
type Technician = Resource & { qualifications: string[] };
type StoredKey = StoredResponse & { appointmentId: string };

class FakeClient {
  appointments: AppointmentRecord[] = [];
  keys: NewIdempotencyKey[] = [];

  constructor(private readonly store: InMemoryStore) {}

  async query(sql: string): Promise<{ rows: never[] }> {
    if (sql === 'COMMIT') {
      this.store.appointments.push(...this.appointments);
      for (const key of this.keys) {
        this.store.keys.set(key.key, key);
      }
    }
    if (sql === 'COMMIT' || sql === 'ROLLBACK') {
      this.appointments = [];
      this.keys = [];
    }
    return { rows: [] };
  }

  release(): void {}
}

function tx(client: PoolClient): FakeClient {
  return client as unknown as FakeClient;
}

function overlaps(a: { startAt: Date; endAt: Date }, start: Date, end: Date): boolean {
  return a.startAt < end && start < a.endAt;
}

export class InMemoryStore {
  customers = new Set(['customer-1', 'customer-2']);
  vehicles = new Map([
    ['vehicle-1', 'customer-1'],
    ['vehicle-2', 'customer-2'],
  ]);
  dealerships = new Set(['dealership-1']);
  serviceTypes = new Map([['oil', { id: 'oil', durationMinutes: 90, qualificationId: 'oil-qualification' }]]);
  bays: Resource[] = [
    { id: 'bay-1', dealershipId: 'dealership-1' },
    { id: 'bay-2', dealershipId: 'dealership-1' },
  ];
  technicians: Technician[] = [
    { id: 'tech-1', dealershipId: 'dealership-1', qualifications: ['oil-qualification'] },
    { id: 'tech-2', dealershipId: 'dealership-1', qualifications: ['oil-qualification'] },
  ];

  appointments: AppointmentRecord[] = [];
  keys = new Map<string, StoredKey>();
  insertFailures: Error[] = [];
  keyInsertFailures: Error[] = [];
  beforeKeyInsert?: () => void;

  readonly pool = {
    connect: jest.fn(async () => new FakeClient(this) as unknown as PoolClient),
  };

  readonly references = {
    findCustomer: jest.fn(async (_client: PoolClient, id: string) => (this.customers.has(id) ? { id } : undefined)),
    findVehicle: jest.fn(async (_client: PoolClient, id: string) => {
      const customerId = this.vehicles.get(id);
      return customerId === undefined ? undefined : { id, customerId };
    }),
    findDealership: jest.fn(async (_client: PoolClient, id: string) => (this.dealerships.has(id) ? { id } : undefined)),
    findServiceType: jest.fn(async (_client: PoolClient, id: string) => this.serviceTypes.get(id)),
  };

  readonly dealershipCache = {
    get: jest.fn((client: PoolClient, id: string) => this.references.findDealership(client, id)),
  };

  readonly availability = {
    findFreeBays: jest.fn(async (client: PoolClient, dealershipId: string, start: Date, end: Date) =>
      this.bays
        .filter((bay) => bay.dealershipId === dealershipId)
        .filter((bay) => !this.visible(client).some((a) => a.bayId === bay.id && overlaps(a, start, end)))
        .map((bay) => bay.id)
        .sort(),
    ),
    findFreeTechnicians: jest.fn(
      async (client: PoolClient, dealershipId: string, qualificationId: string, start: Date, end: Date) =>
        this.technicians
          .filter((t) => t.dealershipId === dealershipId && t.qualifications.includes(qualificationId))
          .filter((t) => !this.visible(client).some((a) => a.technicianId === t.id && overlaps(a, start, end)))
          .map((t) => t.id)
          .sort(),
    ),
  };

  readonly appointmentRepository = {
    insert: jest.fn(async (client: PoolClient, appointment: NewAppointment) => {
      const failure = this.insertFailures.shift();
      if (failure !== undefined) {
        throw failure;
      }
      const clash = (field: 'bayId' | 'technicianId' | 'vehicleId') =>
        this.visible(client).some(
          (a) => a[field] === appointment[field] && overlaps(a, appointment.startAt, appointment.endAt),
        );
      if (clash('bayId')) throw pgFailure('23P01', BAY_OVERLAP);
      if (clash('technicianId')) throw pgFailure('23P01', TECHNICIAN_OVERLAP);
      if (clash('vehicleId')) throw pgFailure('23P01', VEHICLE_OVERLAP);
      const record: AppointmentRecord = {
        ...appointment,
        status: 'CONFIRMED',
        createdAt: new Date('2026-11-26T08:00:00.000Z'),
      };
      tx(client).appointments.push(record);
      return record;
    }),
    cancelIfConfirmed: jest.fn(async (_client: PoolClient, id: string, customerId: string) => {
      const index = this.appointments.findIndex(
        (a) => a.id === id && a.customerId === customerId && a.status === 'CONFIRMED',
      );
      if (index === -1) {
        return undefined;
      }
      this.appointments[index] = { ...this.appointments[index], status: 'CANCELLED' };
      return this.appointments[index];
    }),
    findByIdAndCustomer: jest.fn(async (_client: PoolClient, id: string, customerId: string) =>
      this.appointments.find((a) => a.id === id && a.customerId === customerId),
    ),
  };

  readonly idempotency = {
    find: jest.fn(async (_pool: Pool, key: string): Promise<StoredResponse | undefined> => {
      const stored = this.keys.get(key);
      return (
        stored && {
          requestHash: stored.requestHash,
          responseStatus: stored.responseStatus,
          responseBody: stored.responseBody,
        }
      );
    }),
    insert: jest.fn(async (client: PoolClient, row: NewIdempotencyKey) => {
      this.beforeKeyInsert?.();
      const failure = this.keyInsertFailures.shift();
      if (failure !== undefined) {
        throw failure;
      }
      if (this.keys.has(row.key)) {
        throw pgFailure('23505', 'idempotency_key_pkey');
      }
      tx(client).keys.push(row);
    }),
  };

  addAppointment(overrides: Partial<AppointmentRecord> = {}): AppointmentRecord {
    const record: AppointmentRecord = {
      id: `appointment-${this.appointments.length + 1}`,
      customerId: 'customer-1',
      vehicleId: 'vehicle-1',
      dealershipId: 'dealership-1',
      serviceTypeId: 'oil',
      bayId: 'bay-1',
      technicianId: 'tech-1',
      startAt: new Date('2026-11-28T09:00:00.000Z'),
      endAt: new Date('2026-11-28T10:30:00.000Z'),
      status: 'CONFIRMED',
      createdAt: new Date('2026-11-26T08:00:00.000Z'),
      ...overrides,
    };
    this.appointments.push(record);
    return record;
  }

  storeKey(key: string, stored: StoredResponse, appointmentId = 'appointment-stored'): void {
    this.keys.set(key, { ...stored, appointmentId });
  }

  private visible(client: PoolClient): AppointmentRecord[] {
    return [...this.appointments, ...tx(client).appointments].filter((a) => a.status === 'CONFIRMED');
  }
}

export function bookCommand(overrides: Partial<BookCommand> = {}): BookCommand {
  return {
    idempotencyKey: 'key-1',
    customerId: 'customer-1',
    vehicleId: 'vehicle-1',
    dealershipId: 'dealership-1',
    serviceTypeId: 'oil',
    startAt: new Date('2026-11-28T09:00:00.000Z'),
    ...overrides,
  };
}

export function storedReply(command: BookCommand, body: unknown = { id: 'appointment-stored' }): StoredResponse {
  return { requestHash: requestHash(command), responseStatus: 201, responseBody: body };
}

export function captureLogger(): { logger: Logger; lines: Array<Record<string, unknown>> } {
  const lines: Array<Record<string, unknown>> = [];
  const logger = pino({ level: 'info' }, { write: (line: string) => lines.push(JSON.parse(line)) });
  return { logger, lines };
}

export function createService(store: InMemoryStore, overrides: Partial<BookingServiceDeps> = {}): BookingService {
  const pool = store.pool as unknown as Pool;
  return new BookingService({
    pool,
    transaction: (fn) => withTransaction(pool, fn),
    logger: pino({ level: 'silent' }),
    dealershipCache: store.dealershipCache,
    references: store.references,
    availability: store.availability,
    appointments: store.appointmentRepository,
    idempotency: store.idempotency,
    maxAttempts: 4,
    retryDelayMinMs: 10,
    retryDelayMaxMs: 50,
    sleep: jest.fn(async () => {}),
    random: () => 0,
    ...overrides,
  });
}
