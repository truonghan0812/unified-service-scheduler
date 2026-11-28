import { requestHash } from '../../src/domain/hash';

describe('requestHash', () => {
  const startAt = new Date('2026-11-28T09:00:00.000Z');

  it('gives one hash for the same fields in a different key order', () => {
    const first = requestHash({
      customerId: 'c',
      vehicleId: 'v',
      dealershipId: 'd',
      serviceTypeId: 's',
      startAt,
    });
    const second = requestHash({
      startAt,
      serviceTypeId: 's',
      dealershipId: 'd',
      vehicleId: 'v',
      customerId: 'c',
    });
    expect(second).toBe(first);
  });

  it('gives another hash for a different vehicleId', () => {
    const base = { customerId: 'c', vehicleId: 'v', dealershipId: 'd', serviceTypeId: 's', startAt };
    expect(requestHash({ ...base, vehicleId: 'other' })).not.toBe(requestHash(base));
  });
});
