import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { DAY, IDS, bookingBody, useTestApp } from './support/testApp';

const ctx = useTestApp();

const UNKNOWN = {
  customerId: '60000000-0000-4000-8000-000000000099',
  vehicleId: '70000000-0000-4000-8000-000000000099',
  dealershipId: '10000000-0000-4000-8000-000000000099',
  serviceTypeId: '50000000-0000-4000-8000-000000000099',
};

describe('POST /appointments', () => {
  it('is 409 VEHICLE_OVERLAP when the same vehicle books brakes over its oil change', async () => {
    const oil = await ctx.book('overlap-oil', bookingBody());
    const brakes = await ctx.book('overlap-brakes', bookingBody({ serviceTypeId: IDS.brakes }));

    expect(oil.status).toBe(201);
    expect(brakes.status).toBe(409);
    expect(brakes.body.error.code).toBe('VEHICLE_OVERLAP');
    expect(await ctx.counts()).toEqual({ appointments: 1, confirmed: 1, keys: 1 });
  });

  it.each([
    ['missing', undefined],
    ['blank', '   '],
  ])('is 400 MISSING_IDEMPOTENCY_KEY when the key is %s, and writes nothing', async (_label, key) => {
    const req = request(ctx.server).post('/appointments');
    const res = await (key === undefined ? req : req.set('Idempotency-Key', key)).send(bookingBody());

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('MISSING_IDEMPOTENCY_KEY');
    expect(await ctx.counts()).toEqual({ appointments: 0, confirmed: 0, keys: 0 });
  });

  it('is 400 OUTSIDE_HOURS before opening and leaves the key free for a valid time', async () => {
    const early = await ctx.book('hours-key', bookingBody({ startAt: `${DAY}T07:00:00Z` }));
    expect(early.status).toBe(400);
    expect(early.body.error.code).toBe('OUTSIDE_HOURS');
    expect(await ctx.hasKey('hours-key')).toBe(false);

    const valid = await ctx.book('hours-key', bookingBody({ startAt: `${DAY}T09:00:00Z` }));
    expect(valid.status).toBe(201);

    const late = await ctx.book('hours-late', bookingBody({ startAt: `${DAY}T15:31:00Z` }));
    expect(late.status).toBe(400);
    expect(late.body.error.code).toBe('OUTSIDE_HOURS');
  });

  it('fills dealership B for the day, then 409 leaves the key free for after a cancel', async () => {
    const starts = ['08:00', '09:30', '11:00', '12:30', '14:00', '15:30'];
    const booked = [];
    for (const [index, time] of starts.entries()) {
      const res = await ctx.book(
        `day-${index + 1}`,
        bookingBody({ dealershipId: IDS.dealershipB, startAt: `${DAY}T${time}:00.000Z` }),
      );
      expect(res.status).toBe(201);
      booked.push(res.body);
    }
    for (let i = 1; i < booked.length; i += 1) {
      expect(booked[i].startAt).toBe(booked[i - 1].endAt);
    }
    expect(booked[booked.length - 1].endAt).toBe(`${DAY}T17:00:00.000Z`);

    const seventhBody = bookingBody({ dealershipId: IDS.dealershipB, startAt: `${DAY}T08:00:00.000Z` });
    const full = await ctx.book('day-7', seventhBody);
    expect(full.status).toBe(409);
    expect(full.body.error.code).toBe('NO_CAPACITY');
    expect(await ctx.hasKey('day-7')).toBe(false);

    expect((await ctx.cancel(booked[0].id, IDS.customer1)).status).toBe(200);
    const retried = await ctx.book('day-7', seventhBody);
    expect(retried.status).toBe(201);

    const closing = await ctx.book(
      'day-closing',
      bookingBody({ dealershipId: IDS.dealershipB, startAt: `${DAY}T17:00:00.000Z` }),
    );
    expect(closing.status).toBe(400);
    expect(closing.body.error.code).toBe('OUTSIDE_HOURS');
  });

  it("rejects a direct insert with another dealership's bay, and books A with A's resources", async () => {
    await expect(
      ctx.pool.query(
        `INSERT INTO appointment (id, customer_id, vehicle_id, dealership_id, service_type_id,
                                  bay_id, technician_id, start_at, end_at, status)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'CONFIRMED')`,
        [
          randomUUID(),
          IDS.customer1,
          IDS.vehicle1,
          IDS.dealershipA,
          IDS.oil,
          IDS.bayB1,
          IDS.technicianAOil,
          `${DAY}T09:00:00Z`,
          `${DAY}T10:30:00Z`,
        ],
      ),
    ).rejects.toMatchObject({ code: '23503' });

    const res = await ctx.book('dealership-a', bookingBody());
    expect(res.status).toBe(201);
    expect([IDS.bayA1, IDS.bayA2]).toContain(res.body.bayId);
    expect(res.body.technicianId).toBe(IDS.technicianAOil);
  });

  it("is 400 VEHICLE_NOT_OWNED for another customer's vehicle", async () => {
    const res = await ctx.book('not-owned', bookingBody({ vehicleId: IDS.vehicle3 }));

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VEHICLE_NOT_OWNED');
    expect(await ctx.counts()).toEqual({ appointments: 0, confirmed: 0, keys: 0 });
  });

  it.each(Object.entries(UNKNOWN))('is 404 for an unknown %s and writes no key', async (field, id) => {
    const res = await ctx.book(`unknown-${field}`, bookingBody({ [field]: id }));

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(await ctx.counts()).toEqual({ appointments: 0, confirmed: 0, keys: 0 });
  });

  it('sets endAt from the service duration and uses the qualified technician', async () => {
    const oil = await ctx.book('duration-oil', bookingBody());
    expect(oil.status).toBe(201);
    expect(oil.body.endAt).toBe(`${DAY}T10:30:00.000Z`);

    const brakes = await ctx.book('duration-brakes', bookingBody({ vehicleId: IDS.vehicle2, serviceTypeId: IDS.brakes }));
    expect(brakes.status).toBe(201);
    expect(brakes.body.endAt).toBe(`${DAY}T11:00:00.000Z`);
    expect(brakes.body.technicianId).toBe(IDS.technicianABrakes);
  });

  it('is 400 INVALID_INPUT when the body includes endAt', async () => {
    const res = await ctx.book('with-end', bookingBody({ endAt: `${DAY}T10:30:00.000Z` }));

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_INPUT');
    expect(await ctx.counts()).toEqual({ appointments: 0, confirmed: 0, keys: 0 });
  });

  it('is 409 NO_CAPACITY for brakes at dealership B, which has no brakes technician', async () => {
    const res = await ctx.book('b-brakes', bookingBody({ dealershipId: IDS.dealershipB, serviceTypeId: IDS.brakes }));

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NO_CAPACITY');
  });

  it('is 422 IDEMPOTENCY_KEY_REUSED for the same key with a different vehicleId', async () => {
    expect((await ctx.book('reused', bookingBody())).status).toBe(201);
    const res = await ctx.book('reused', bookingBody({ vehicleId: IDS.vehicle2 }));

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await ctx.counts()).toEqual({ appointments: 1, confirmed: 1, keys: 1 });
  });
});
