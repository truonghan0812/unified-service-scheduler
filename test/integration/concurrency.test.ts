import { DAY, IDS, bookingBody, useTestApp } from './support/testApp';

const ctx = useTestApp();

describe('concurrent bookings', () => {
  it('gives one 201 and one 409 NO_CAPACITY for two vehicles racing for dealership B', async () => {
    const startAt = `${DAY}T09:00:00.000Z`;
    const responses = await Promise.all([
      ctx.book('race-vehicle-1', bookingBody({ dealershipId: IDS.dealershipB, vehicleId: IDS.vehicle1, startAt })),
      ctx.book('race-vehicle-2', bookingBody({ dealershipId: IDS.dealershipB, vehicleId: IDS.vehicle2, startAt })),
    ]);

    expect(responses.map((res) => res.status).sort()).toEqual([201, 409]);
    const loser = responses.find((res) => res.status === 409);
    expect(loser?.body.error.code).toBe('NO_CAPACITY');
    expect(await ctx.counts()).toEqual({ appointments: 1, confirmed: 1, keys: 1 });
  });

  it('gives both requests the same 201 when the same key and body race', async () => {
    const body = bookingBody({ dealershipId: IDS.dealershipB });
    const [first, second] = await Promise.all([ctx.book('race-same-key', body), ctx.book('race-same-key', body)]);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.id).toBe(first.body.id);
    expect(second.body).toEqual(first.body);
    expect(second.text).toBe(first.text);
    expect(await ctx.counts()).toEqual({ appointments: 1, confirmed: 1, keys: 1 });
  });
});
