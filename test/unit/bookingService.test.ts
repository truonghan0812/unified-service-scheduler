import {
  BAY_OVERLAP,
  InMemoryStore,
  TECHNICIAN_OVERLAP,
  VEHICLE_OVERLAP,
  bookCommand,
  captureLogger,
  createService,
  pgFailure,
  storedReply,
} from './support/inMemoryStore';

let store: InMemoryStore;

beforeEach(() => {
  store = new InMemoryStore();
});

const insertedPairs = () =>
  store.appointmentRepository.insert.mock.calls.map(([, appointment]) => [appointment.bayId, appointment.technicianId]);

describe('book: idempotency key lookup', () => {
  it('returns the stored reply for the same key and hash without loading or inserting', async () => {
    const command = bookCommand();
    const stored = storedReply(command, { id: 'appointment-stored', status: 'CONFIRMED' });
    store.storeKey(command.idempotencyKey, stored);

    const result = await createService(store).book(command, 'corr-1');

    expect(result).toEqual({ status: 201, body: stored.responseBody });
    expect(store.pool.connect).not.toHaveBeenCalled();
    expect(store.references.findCustomer).not.toHaveBeenCalled();
    expect(store.references.findVehicle).not.toHaveBeenCalled();
    expect(store.references.findServiceType).not.toHaveBeenCalled();
    expect(store.dealershipCache.get).not.toHaveBeenCalled();
    expect(store.appointmentRepository.insert).not.toHaveBeenCalled();
  });

  it('is 422 for the same key with a different hash and inserts nothing', async () => {
    store.storeKey('key-1', storedReply(bookCommand({ vehicleId: 'vehicle-other' })));

    await expect(createService(store).book(bookCommand(), 'corr-1')).rejects.toMatchObject({
      status: 422,
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
    expect(store.appointmentRepository.insert).not.toHaveBeenCalled();
    expect(store.idempotency.insert).not.toHaveBeenCalled();
  });
});

describe('book: validation inside the transaction', () => {
  it.each([
    ['customer', { customerId: 'customer-unknown' }],
    ['vehicle', { vehicleId: 'vehicle-unknown' }],
    ['dealership', { dealershipId: 'dealership-unknown' }],
    ['service type', { serviceTypeId: 'service-unknown' }],
  ])('is 404 for an unknown %s and leaves no key', async (_label, overrides) => {
    await expect(createService(store).book(bookCommand(overrides), 'corr-1')).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
    expect(store.idempotency.insert).not.toHaveBeenCalled();
    expect(store.keys.size).toBe(0);
    expect(store.appointments).toHaveLength(0);
  });

  it('is 400 VEHICLE_NOT_OWNED for a vehicle owned by the other customer', async () => {
    await expect(createService(store).book(bookCommand({ vehicleId: 'vehicle-2' }), 'corr-1')).rejects.toMatchObject({
      status: 400,
      code: 'VEHICLE_NOT_OWNED',
    });
    expect(store.appointmentRepository.insert).not.toHaveBeenCalled();
  });

  it('is 400 OUTSIDE_HOURS and does not search availability', async () => {
    const command = bookCommand({ startAt: new Date('2026-11-28T07:00:00.000Z') });

    await expect(createService(store).book(command, 'corr-1')).rejects.toMatchObject({
      status: 400,
      code: 'OUTSIDE_HOURS',
    });
    expect(store.availability.findFreeBays).not.toHaveBeenCalled();
    expect(store.availability.findFreeTechnicians).not.toHaveBeenCalled();
  });

  it.each([
    ['bay', 'findFreeBays'],
    ['technician', 'findFreeTechnicians'],
  ] as const)('is 409 NO_CAPACITY with no insert when the %s list is empty', async (_label, method) => {
    store.availability[method].mockResolvedValueOnce([]);

    await expect(createService(store).book(bookCommand(), 'corr-1')).rejects.toMatchObject({
      status: 409,
      code: 'NO_CAPACITY',
    });
    expect(store.appointmentRepository.insert).not.toHaveBeenCalled();
    expect(store.pool.connect).toHaveBeenCalledTimes(1);
  });
});

describe('book: choosing and retrying', () => {
  it('uses the lowest bay id and lowest technician id', async () => {
    const result = await createService(store).book(bookCommand(), 'corr-1');

    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({ bayId: 'bay-1', technicianId: 'tech-1', status: 'CONFIRMED' });
    expect(insertedPairs()).toEqual([['bay-1', 'tech-1']]);
    expect(store.appointments).toHaveLength(1);
    expect(store.keys.size).toBe(1);
  });

  it('after a bay exclusion, uses the other bay and the same technician', async () => {
    store.insertFailures.push(pgFailure('23P01', BAY_OVERLAP));

    const result = await createService(store).book(bookCommand(), 'corr-1');

    expect(result.status).toBe(201);
    expect(insertedPairs()).toEqual([
      ['bay-1', 'tech-1'],
      ['bay-2', 'tech-1'],
    ]);
  });

  it('after a technician exclusion, uses the other technician', async () => {
    store.insertFailures.push(pgFailure('23P01', TECHNICIAN_OVERLAP));

    const result = await createService(store).book(bookCommand(), 'corr-1');

    expect(result.status).toBe(201);
    expect(insertedPairs()).toEqual([
      ['bay-1', 'tech-1'],
      ['bay-1', 'tech-2'],
    ]);
  });

  it('is 409 VEHICLE_OVERLAP after one attempt on a vehicle exclusion', async () => {
    store.insertFailures.push(pgFailure('23P01', VEHICLE_OVERLAP));

    await expect(createService(store).book(bookCommand(), 'corr-1')).rejects.toMatchObject({
      status: 409,
      code: 'VEHICLE_OVERLAP',
    });
    expect(store.appointmentRepository.insert).toHaveBeenCalledTimes(1);
    expect(store.keys.size).toBe(0);
  });

  it('retries a deadlock with the first bay still eligible', async () => {
    store.insertFailures.push(pgFailure('40P01'));

    const result = await createService(store).book(bookCommand(), 'corr-1');

    expect(result.status).toBe(201);
    expect(insertedPairs()).toEqual([
      ['bay-1', 'tech-1'],
      ['bay-1', 'tech-1'],
    ]);
  });

  it('retries a deadlock raised while reading availability, before any insert', async () => {
    store.availability.findFreeBays.mockRejectedValueOnce(pgFailure('40P01'));
    const sleep = jest.fn(async () => {});

    const result = await createService(store, { sleep }).book(bookCommand(), 'corr-1');

    expect(result.status).toBe(201);
    expect(insertedPairs()).toEqual([['bay-1', 'tech-1']]);
    expect(store.pool.connect).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('is 409 NO_CAPACITY after a read deadlock on every attempt, with the key re-checked', async () => {
    store.references.findCustomer.mockRejectedValue(pgFailure('40P01'));
    const sleep = jest.fn(async () => {});
    const { logger, lines } = captureLogger();

    await expect(createService(store, { sleep, logger }).book(bookCommand(), 'corr-1')).rejects.toMatchObject({
      status: 409,
      code: 'NO_CAPACITY',
    });
    expect(store.pool.connect).toHaveBeenCalledTimes(4);
    expect(store.appointmentRepository.insert).not.toHaveBeenCalled();
    expect(store.idempotency.find).toHaveBeenCalledTimes(5);
    expect(sleep).toHaveBeenCalledTimes(3);
    expect(lines.map((line) => line.outcome)).toEqual(['conflict']);
  });

  it('is 409 NO_CAPACITY after four bay collisions', async () => {
    store.bays.push({ id: 'bay-3', dealershipId: 'dealership-1' }, { id: 'bay-4', dealershipId: 'dealership-1' });
    store.insertFailures.push(...Array.from({ length: 4 }, () => pgFailure('23P01', BAY_OVERLAP)));
    const sleep = jest.fn(async () => {});

    await expect(createService(store, { sleep }).book(bookCommand(), 'corr-1')).rejects.toMatchObject({
      status: 409,
      code: 'NO_CAPACITY',
    });
    expect(insertedPairs()).toEqual([
      ['bay-1', 'tech-1'],
      ['bay-2', 'tech-1'],
      ['bay-3', 'tech-1'],
      ['bay-4', 'tech-1'],
    ]);
    expect(sleep).toHaveBeenCalledTimes(3);
    expect(store.keys.size).toBe(0);
  });
});

describe('book: same-key race on insert', () => {
  it('replays the stored reply after 23505 when the key is visible with the same hash', async () => {
    const command = bookCommand();
    const winner = store.addAppointment({
      id: 'appointment-winner',
      startAt: new Date('2026-11-28T13:00:00.000Z'),
      endAt: new Date('2026-11-28T14:30:00.000Z'),
    });
    store.beforeKeyInsert = () => {
      store.storeKey(command.idempotencyKey, storedReply(command, { id: winner.id }), winner.id);
    };

    const result = await createService(store).book(command, 'corr-1');

    expect(result).toEqual({ status: 201, body: { id: winner.id } });
    expect(store.appointments.map((a) => a.id)).toEqual([winner.id]);
    expect(store.keys.size).toBe(1);
  });

  it('is 500 after 23505 on the key when the key is still not visible', async () => {
    store.keyInsertFailures.push(pgFailure('23505', 'idempotency_key_pkey'));

    await expect(createService(store).book(bookCommand(), 'corr-1')).rejects.toMatchObject({
      status: 500,
      code: 'INTERNAL_ERROR',
    });
    expect(store.appointments).toHaveLength(0);
    expect(store.idempotency.find).toHaveBeenCalledTimes(2);
  });
});

describe.each([
  [
    'no free bay',
    (s: InMemoryStore, show: () => void) => {
      s.availability.findFreeBays.mockImplementationOnce(async () => {
        show();
        return [];
      });
    },
  ],
  [
    'a vehicle overlap',
    (s: InMemoryStore, show: () => void) => {
      s.appointmentRepository.insert.mockImplementationOnce(async () => {
        show();
        throw pgFailure('23P01', VEHICLE_OVERLAP);
      });
    },
  ],
  [
    'four bay collisions',
    (s: InMemoryStore, show: () => void) => {
      s.bays.push({ id: 'bay-3', dealershipId: 'dealership-1' }, { id: 'bay-4', dealershipId: 'dealership-1' });
      let attempts = 0;
      s.appointmentRepository.insert.mockImplementation(async () => {
        attempts += 1;
        if (attempts === 4) {
          show();
        }
        throw pgFailure('23P01', BAY_OVERLAP);
      });
    },
  ],
  [
    'four read deadlocks',
    (s: InMemoryStore, show: () => void) => {
      let attempts = 0;
      s.references.findCustomer.mockImplementation(async () => {
        attempts += 1;
        if (attempts === 4) {
          show();
        }
        throw pgFailure('40P01');
      });
    },
  ],
])('book: key re-checked before a 409 after %s', (_label, arrange) => {
  it('replays the stored reply when the key now has the same hash, with no conflict outcome', async () => {
    const command = bookCommand();
    const stored = storedReply(command, { id: 'appointment-twin' });
    arrange(store, () => store.storeKey(command.idempotencyKey, stored));
    const { logger, lines } = captureLogger();

    const result = await createService(store, { logger }).book(command, 'corr-1');

    expect(result).toEqual({ status: 201, body: stored.responseBody });
    const outcomes = lines.map((line) => line.outcome);
    expect(outcomes).toEqual(['idempotent_replay']);
    expect(outcomes).not.toContain('conflict');
  });

  it('is 422 when the key now has a different hash, with no conflict outcome', async () => {
    const command = bookCommand();
    arrange(store, () => store.storeKey(command.idempotencyKey, storedReply(bookCommand({ vehicleId: 'vehicle-x' }))));
    const { logger, lines } = captureLogger();

    await expect(createService(store, { logger }).book(command, 'corr-1')).rejects.toMatchObject({
      status: 422,
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
    expect(lines.map((line) => line.outcome)).not.toContain('conflict');
  });
});

describe('book: other database errors', () => {
  it.each([
    ['a foreign-key violation (23503)', pgFailure('23503', 'appointment_bay_id_dealership_id_fkey')],
    ['a generic error', new Error('boom')],
  ])('is 500 INTERNAL_ERROR after one attempt for %s', async (_label, failure) => {
    store.insertFailures.push(failure);

    await expect(createService(store).book(bookCommand(), 'corr-1')).rejects.toMatchObject({
      status: 500,
      code: 'INTERNAL_ERROR',
    });
    expect(store.appointmentRepository.insert).toHaveBeenCalledTimes(1);
    expect(store.keys.size).toBe(0);
  });

  it('is 503 UNAVAILABLE with no second attempt for a statement timeout (57014)', async () => {
    store.insertFailures.push(pgFailure('57014'));

    await expect(createService(store).book(bookCommand(), 'corr-1')).rejects.toMatchObject({
      status: 503,
      code: 'UNAVAILABLE',
    });
    expect(store.appointmentRepository.insert).toHaveBeenCalledTimes(1);
    expect(store.pool.connect).toHaveBeenCalledTimes(1);
  });

  it('is 503 UNAVAILABLE with no second attempt for a connection error', async () => {
    store.pool.connect.mockRejectedValueOnce(pgFailure('ECONNREFUSED'));

    await expect(createService(store).book(bookCommand(), 'corr-1')).rejects.toMatchObject({
      status: 503,
      code: 'UNAVAILABLE',
    });
    expect(store.pool.connect).toHaveBeenCalledTimes(1);
    expect(store.appointmentRepository.insert).not.toHaveBeenCalled();
  });
});

describe('cancel and get', () => {
  it('cancels a confirmed row, and a second cancel returns the same record', async () => {
    const appointment = store.addAppointment();
    const service = createService(store);

    const first = await service.cancel(appointment.id, 'customer-1');
    const second = await service.cancel(appointment.id, 'customer-1');

    expect(first.status).toBe('CANCELLED');
    expect(second).toEqual(first);
  });

  it("is 404 for another customer's appointment and leaves it CONFIRMED", async () => {
    const appointment = store.addAppointment();

    await expect(createService(store).cancel(appointment.id, 'customer-2')).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
    expect(store.appointments[0].status).toBe('CONFIRMED');
  });

  it("is 404 on get for another customer's appointment", async () => {
    const appointment = store.addAppointment();
    const service = createService(store);

    await expect(service.get(appointment.id, 'customer-2')).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    await expect(service.get(appointment.id, 'customer-1')).resolves.toMatchObject({
      id: appointment.id,
      status: 'CONFIRMED',
    });
  });
});
