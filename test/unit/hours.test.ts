import { fitsOpeningHours } from '../../src/domain/hours';

const at = (iso: string) => new Date(iso);
const plusMinutes = (start: Date, minutes: number) => new Date(start.getTime() + minutes * 60_000);

describe('fitsOpeningHours', () => {
  it.each([
    ['08:00 plus 90 minutes', '2026-11-28T08:00:00Z'],
    ['15:30 plus 90 minutes, ending at 17:00', '2026-11-28T15:30:00Z'],
    ['08:07 plus 90 minutes', '2026-11-28T08:07:00Z'],
  ])('fits %s', (_label, start) => {
    expect(fitsOpeningHours(at(start), plusMinutes(at(start), 90))).toBe(true);
  });

  it.each([
    ['a 07:59 start', '2026-11-28T07:59:00Z'],
    ['15:31 plus 90 minutes', '2026-11-28T15:31:00Z'],
  ])('rejects %s', (_label, start) => {
    expect(fitsOpeningHours(at(start), plusMinutes(at(start), 90))).toBe(false);
  });

  it('rejects an interval that crosses midnight UTC', () => {
    expect(fitsOpeningHours(at('2026-11-28T23:00:00Z'), at('2026-11-29T00:30:00Z'))).toBe(false);
  });
});
