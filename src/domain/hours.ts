const MS_PER_MINUTE = 60_000;
const OPEN_MS = 8 * 60 * MS_PER_MINUTE;
const CLOSE_MS = 17 * 60 * MS_PER_MINUTE;

// Opening hours are 08:00-17:00 UTC, every day. Only UTC accessors are used so the
// host time zone cannot shift the window.
export function fitsOpeningHours(start: Date, end: Date): boolean {
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
    return false;
  }
  if (
    start.getUTCFullYear() !== end.getUTCFullYear() ||
    start.getUTCMonth() !== end.getUTCMonth() ||
    start.getUTCDate() !== end.getUTCDate()
  ) {
    return false;
  }
  return msOfUtcDay(start) >= OPEN_MS && msOfUtcDay(end) <= CLOSE_MS;
}

function msOfUtcDay(date: Date): number {
  return (
    date.getUTCHours() * 60 * MS_PER_MINUTE +
    date.getUTCMinutes() * MS_PER_MINUTE +
    date.getUTCSeconds() * 1000 +
    date.getUTCMilliseconds()
  );
}
