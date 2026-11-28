import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { IDS, bookingBody, useTestApp } from './support/testApp';

const ctx = useTestApp();

describe('cancel, get, and replay', () => {
  it('replays the original confirmed 201 after a cancel, while GET shows CANCELLED', async () => {
    const body = bookingBody();
    const first = await ctx.book('replay-after-cancel', body);
    expect(first.status).toBe(201);
    expect((await ctx.cancel(first.body.id, IDS.customer1)).status).toBe(200);

    const replay = await ctx.book('replay-after-cancel', body);

    expect(replay.status).toBe(201);
    expect(replay.body).toEqual(first.body);
    expect(replay.text).toBe(first.text);
    expect(replay.body.status).toBe('CONFIRMED');
    const current = await ctx.get(first.body.id, IDS.customer1);
    expect(current.status).toBe(200);
    expect(current.body.status).toBe('CANCELLED');
  });

  it('books the same slot again with a new key after a cancel', async () => {
    const body = bookingBody();
    const first = await ctx.book('rebook-1', body);
    expect(first.status).toBe(201);
    expect((await ctx.cancel(first.body.id, IDS.customer1)).status).toBe(200);

    const second = await ctx.book('rebook-2', body);

    expect(second.status).toBe(201);
    expect(second.body.id).not.toBe(first.body.id);
    expect(await ctx.counts()).toEqual({ appointments: 2, confirmed: 1, keys: 2 });
  });

  it("is 404 for get and cancel with another customer's header, and the row stays CONFIRMED", async () => {
    const booked = await ctx.book('other-customer', bookingBody());
    expect(booked.status).toBe(201);

    const get = await ctx.get(booked.body.id, IDS.customer2);
    const cancel = await ctx.cancel(booked.body.id, IDS.customer2);

    expect(get.status).toBe(404);
    expect(get.body.error.code).toBe('NOT_FOUND');
    expect(cancel.status).toBe(404);
    expect(cancel.body.error.code).toBe('NOT_FOUND');
    expect(await ctx.status(booked.body.id)).toBe('CONFIRMED');
  });

  it('returns 200 CANCELLED for both of two cancels', async () => {
    const booked = await ctx.book('cancel-twice', bookingBody());

    const first = await ctx.cancel(booked.body.id, IDS.customer1);
    const second = await ctx.cancel(booked.body.id, IDS.customer1);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.body.status).toBe('CANCELLED');
    expect(second.body).toEqual(first.body);
  });

  it('is 400 INVALID_INPUT for get and cancel without X-Customer-Id', async () => {
    const id = randomUUID();

    const get = await request(ctx.server).get(`/appointments/${id}`);
    const cancel = await request(ctx.server).post(`/appointments/${id}/cancel`);

    expect(get.status).toBe(400);
    expect(get.body.error.code).toBe('INVALID_INPUT');
    expect(cancel.status).toBe(400);
    expect(cancel.body.error.code).toBe('INVALID_INPUT');
  });
});
