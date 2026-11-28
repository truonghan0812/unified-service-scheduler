import request from 'supertest';
import { useTestApp } from './support/testApp';

const ctx = useTestApp();

describe('health and readiness', () => {
  it('serves GET /health without touching the pool', async () => {
    const query = jest.spyOn(ctx.pool, 'query');
    const connect = jest.spyOn(ctx.pool, 'connect');

    const res = await request(ctx.server).get('/health');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(query).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    query.mockRestore();
    connect.mockRestore();
  });

  it('serves GET /ready on the live test database', async () => {
    const res = await request(ctx.server).get('/ready');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });
});
