import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { Logger } from 'pino';
import type { Config } from '../config';
import { DatabaseUnavailableError, mapDatabaseError } from '../db/databaseError';
import { withTransaction } from '../db/pool';
import { pgError, safeError } from '../db/safeError';
import { AppError, type BookingOutcome } from '../domain/errors';
import { requestHash } from '../domain/hash';
import { fitsOpeningHours } from '../domain/hours';
import type { DealershipCache } from '../reference/dealershipCache';
import {
  appointmentRepository as defaultAppointmentRepository,
  type AppointmentRecord,
  type AppointmentRepository,
  type AppointmentStatus,
} from '../repositories/appointmentRepository';
import {
  availabilityRepository as defaultAvailabilityRepository,
  type AvailabilityRepository,
} from '../repositories/availabilityRepository';
import {
  idempotencyRepository as defaultIdempotencyRepository,
  type IdempotencyRepository,
  type StoredResponse,
} from '../repositories/idempotencyRepository';
import {
  referenceRepository as defaultReferenceRepository,
  type ReferenceRepository,
} from '../repositories/referenceRepository';

export type BookCommand = {
  idempotencyKey: string;
  customerId: string;
  vehicleId: string;
  dealershipId: string;
  serviceTypeId: string;
  startAt: Date;
};

export type AppointmentJson = {
  id: string;
  customerId: string;
  vehicleId: string;
  dealershipId: string;
  serviceTypeId: string;
  bayId: string;
  technicianId: string;
  startAt: string;
  endAt: string;
  status: AppointmentStatus;
  createdAt: string;
};

export type BookResult = {
  status: number;
  body: unknown;
};

export type TransactionRunner = <T>(fn: (client: PoolClient) => Promise<T>) => Promise<T>;

export type BookingServiceDeps = {
  pool: Pool;
  transaction: TransactionRunner;
  logger: Logger;
  dealershipCache: Pick<DealershipCache, 'get'>;
  references: ReferenceRepository;
  availability: AvailabilityRepository;
  appointments: AppointmentRepository;
  idempotency: IdempotencyRepository;
  maxAttempts: number;
  retryDelayMinMs: number;
  retryDelayMaxMs: number;
  sleep: (ms: number) => Promise<void>;
  random: () => number;
};

type Choice = { bayId: string; technicianId: string; start: Date; end: Date };

type LogIds = {
  customerId: string;
  vehicleId: string;
  dealershipId: string;
  serviceTypeId: string;
  appointmentId?: string;
  bayId?: string;
  technicianId?: string;
};

const BAY_OVERLAP = 'appointment_no_bay_overlap';
const TECHNICIAN_OVERLAP = 'appointment_no_technician_overlap';
const VEHICLE_OVERLAP = 'appointment_no_vehicle_overlap';

export class BookingService {
  constructor(private readonly deps: BookingServiceDeps) {}

  async book(command: BookCommand, correlationId: string): Promise<BookResult> {
    const hash = requestHash(command);
    const ids: LogIds = {
      customerId: command.customerId,
      vehicleId: command.vehicleId,
      dealershipId: command.dealershipId,
      serviceTypeId: command.serviceTypeId,
    };

    const stored = await this.findKey(command.idempotencyKey, correlationId, ids, 0);
    if (stored !== undefined) {
      return this.replay(stored, hash, correlationId, ids, 0);
    }

    const skippedBays = new Set<string>();
    const skippedTechnicians = new Set<string>();

    for (let attempt = 0; attempt < this.deps.maxAttempts; attempt += 1) {
      const retries = attempt;
      let tried: Choice | undefined;

      try {
        const body = await this.deps.transaction(async (client) => {
          const choice = await this.choose(client, command, skippedBays, skippedTechnicians);
          if (choice === undefined) {
            return undefined;
          }
          tried = choice;
          return this.insert(client, command, hash, choice);
        });
        if (body === undefined) {
          const raced = await this.findKey(command.idempotencyKey, correlationId, ids, retries);
          if (raced !== undefined) {
            return this.replay(raced, hash, correlationId, ids, retries);
          }
          throw this.conflict('NO_CAPACITY', 'No free bay and qualified technician for the whole service', retries, correlationId, ids);
        }
        this.logOutcome('confirmed', retries, correlationId, {
          ...ids,
          appointmentId: body.id,
          bayId: body.bayId,
          technicianId: body.technicianId,
        });
        return { status: 201, body };
      } catch (err) {
        if (err instanceof AppError) {
          throw err;
        }
        if (err instanceof DatabaseUnavailableError) {
          throw this.unavailable(retries, correlationId, ids);
        }
        const { code, constraint } = pgError(err);
        if (tried === undefined && code !== '40P01') {
          throw this.internal(err, retries, correlationId, ids);
        }

        const triedIds = tried === undefined ? ids : { ...ids, bayId: tried.bayId, technicianId: tried.technicianId };
        const raced = await this.findKey(command.idempotencyKey, correlationId, triedIds, retries);
        if (raced !== undefined) {
          return this.replay(raced, hash, correlationId, triedIds, retries);
        }

        if (tried !== undefined && code !== '40P01') {
          if (code === '23P01' && constraint === BAY_OVERLAP) {
            skippedBays.add(tried.bayId);
          } else if (code === '23P01' && constraint === TECHNICIAN_OVERLAP) {
            skippedTechnicians.add(tried.technicianId);
          } else if (code === '23P01' && constraint === VEHICLE_OVERLAP) {
            throw this.conflict('VEHICLE_OVERLAP', 'The vehicle already has an overlapping appointment', retries, correlationId, triedIds);
          } else {
            throw this.internal(err, retries, correlationId, triedIds);
          }
        }

        if (attempt + 1 < this.deps.maxAttempts) {
          await this.deps.sleep(this.retryDelay());
        }
      }
    }

    throw this.conflict(
      'NO_CAPACITY',
      'No free bay and qualified technician for the whole service',
      this.deps.maxAttempts - 1,
      correlationId,
      ids,
    );
  }

  async cancel(appointmentId: string, customerId: string): Promise<AppointmentJson> {
    const record = await this.deps.transaction(async (client) => {
      const cancelled = await this.deps.appointments.cancelIfConfirmed(client, appointmentId, customerId);
      return cancelled ?? (await this.deps.appointments.findByIdAndCustomer(client, appointmentId, customerId));
    });
    if (record === undefined) {
      throw appointmentNotFound();
    }
    return toAppointmentJson(record);
  }

  async get(appointmentId: string, customerId: string): Promise<AppointmentJson> {
    const record = await this.deps.transaction((client) =>
      this.deps.appointments.findByIdAndCustomer(client, appointmentId, customerId),
    );
    if (record === undefined) {
      throw appointmentNotFound();
    }
    return toAppointmentJson(record);
  }

  private async choose(
    client: PoolClient,
    command: BookCommand,
    skippedBays: Set<string>,
    skippedTechnicians: Set<string>,
  ): Promise<Choice | undefined> {
    const { references } = this.deps;

    const customer = await references.findCustomer(client, command.customerId);
    if (customer === undefined) {
      throw new AppError(404, 'NOT_FOUND', 'Unknown customer');
    }
    const vehicle = await references.findVehicle(client, command.vehicleId);
    if (vehicle === undefined) {
      throw new AppError(404, 'NOT_FOUND', 'Unknown vehicle');
    }
    const dealership = await this.deps.dealershipCache.get(client, command.dealershipId);
    if (dealership === undefined) {
      throw new AppError(404, 'NOT_FOUND', 'Unknown dealership');
    }
    const serviceType = await references.findServiceType(client, command.serviceTypeId);
    if (serviceType === undefined) {
      throw new AppError(404, 'NOT_FOUND', 'Unknown service type');
    }
    if (vehicle.customerId !== command.customerId) {
      throw new AppError(400, 'VEHICLE_NOT_OWNED', 'The vehicle does not belong to the customer');
    }

    const start = command.startAt;
    const end = new Date(start.getTime() + serviceType.durationMinutes * 60_000);
    if (!fitsOpeningHours(start, end)) {
      throw new AppError(400, 'OUTSIDE_HOURS', 'The whole service does not fit inside opening hours');
    }

    const bays = (await this.deps.availability.findFreeBays(client, command.dealershipId, start, end)).filter(
      (id) => !skippedBays.has(id),
    );
    const technicians = (
      await this.deps.availability.findFreeTechnicians(
        client,
        command.dealershipId,
        serviceType.qualificationId,
        start,
        end,
      )
    ).filter((id) => !skippedTechnicians.has(id));

    if (bays.length === 0 || technicians.length === 0) {
      return undefined;
    }

    return { bayId: bays[0], technicianId: technicians[0], start, end };
  }

  private async insert(client: PoolClient, command: BookCommand, hash: string, choice: Choice): Promise<AppointmentJson> {
    const record = await this.deps.appointments.insert(client, {
      id: randomUUID(),
      customerId: command.customerId,
      vehicleId: command.vehicleId,
      dealershipId: command.dealershipId,
      serviceTypeId: command.serviceTypeId,
      bayId: choice.bayId,
      technicianId: choice.technicianId,
      startAt: choice.start,
      endAt: choice.end,
    });
    const body = toAppointmentJson(record);
    await this.deps.idempotency.insert(client, {
      key: command.idempotencyKey,
      requestHash: hash,
      appointmentId: record.id,
      responseStatus: 201,
      responseBody: body,
    });
    return body;
  }

  private async findKey(
    key: string,
    correlationId: string,
    ids: LogIds,
    retries: number,
  ): Promise<StoredResponse | undefined> {
    try {
      return await this.deps.idempotency.find(this.deps.pool, key);
    } catch (err) {
      if (mapDatabaseError(err) instanceof DatabaseUnavailableError) {
        throw this.unavailable(retries, correlationId, ids);
      }
      throw this.internal(err, retries, correlationId, ids);
    }
  }

  private replay(
    stored: StoredResponse,
    hash: string,
    correlationId: string,
    ids: LogIds,
    retries: number,
  ): BookResult {
    if (stored.requestHash !== hash) {
      throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'The idempotency key was used with a different request');
    }
    this.logOutcome('idempotent_replay', retries, correlationId, ids);
    return { status: stored.responseStatus, body: stored.responseBody };
  }

  private conflict(code: string, message: string, retries: number, correlationId: string, ids: LogIds): AppError {
    this.logOutcome('conflict', retries, correlationId, ids, code);
    return new AppError(409, code, message, { outcome: 'conflict', retries });
  }

  private unavailable(retries: number, correlationId: string, ids: LogIds): AppError {
    this.logOutcome('dependency_failure', retries, correlationId, ids, 'UNAVAILABLE');
    return new AppError(503, 'UNAVAILABLE', 'Database is unavailable', { outcome: 'dependency_failure', retries });
  }

  private internal(err: unknown, retries: number, correlationId: string, ids: LogIds): AppError {
    this.deps.logger.error(
      { outcome: 'internal_error', retries, correlationId, ...ids, errorCode: 'INTERNAL_ERROR', error: safeError(err) },
      'booking outcome',
    );
    return new AppError(500, 'INTERNAL_ERROR', 'Internal error', { outcome: 'internal_error', retries });
  }

  private logOutcome(
    outcome: Exclude<BookingOutcome, 'internal_error'>,
    retries: number,
    correlationId: string,
    ids: LogIds,
    errorCode?: string,
  ): void {
    const fields = { outcome, retries, correlationId, ...ids, ...(errorCode && { errorCode }) };
    if (outcome === 'dependency_failure') {
      this.deps.logger.warn(fields, 'booking outcome');
    } else {
      this.deps.logger.info(fields, 'booking outcome');
    }
  }

  private retryDelay(): number {
    const { retryDelayMinMs: min, retryDelayMaxMs: max } = this.deps;
    return min + Math.floor(this.deps.random() * (max - min + 1));
  }
}

export function createBookingService(
  config: Config,
  pool: Pool,
  logger: Logger,
  dealershipCache: DealershipCache,
): BookingService {
  return new BookingService({
    pool,
    transaction: (fn) => withTransaction(pool, fn),
    logger,
    dealershipCache,
    references: defaultReferenceRepository,
    availability: defaultAvailabilityRepository,
    appointments: defaultAppointmentRepository,
    idempotency: defaultIdempotencyRepository,
    maxAttempts: config.maxAttempts,
    retryDelayMinMs: config.retryDelayMinMs,
    retryDelayMaxMs: config.retryDelayMaxMs,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random: Math.random,
  });
}

export function toAppointmentJson(record: AppointmentRecord): AppointmentJson {
  return {
    id: record.id,
    customerId: record.customerId,
    vehicleId: record.vehicleId,
    dealershipId: record.dealershipId,
    serviceTypeId: record.serviceTypeId,
    bayId: record.bayId,
    technicianId: record.technicianId,
    startAt: record.startAt.toISOString(),
    endAt: record.endAt.toISOString(),
    status: record.status,
    createdAt: record.createdAt.toISOString(),
  };
}

function appointmentNotFound(): AppError {
  return new AppError(404, 'NOT_FOUND', 'Appointment not found');
}
