const CONNECTION_SQLSTATES = new Set([
  '08000',
  '08001',
  '08003',
  '08004',
  '08006',
  '57P01',
  '57P02',
  '57P03',
]);

const CONNECTION_ERRNOS = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'EPIPE',
]);

export class DatabaseUnavailableError extends Error {
  readonly status = 503;
  readonly code = 'UNAVAILABLE';

  constructor(message = 'Database is unavailable') {
    super(message);
    this.name = 'DatabaseUnavailableError';
  }
}

export function mapDatabaseError(err: unknown): unknown {
  if (isUnavailable(err)) {
    return new DatabaseUnavailableError();
  }
  return err;
}

function isUnavailable(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  const code = pgCode(err);
  if (code === '57014') {
    return true;
  }
  if (code !== undefined && (CONNECTION_SQLSTATES.has(code) || CONNECTION_ERRNOS.has(code))) {
    return true;
  }
  return err.message.includes('timeout exceeded when trying to connect');
}

function pgCode(err: Error): string | undefined {
  if (!('code' in err)) {
    return undefined;
  }
  const code = err.code;
  return typeof code === 'string' ? code : undefined;
}
