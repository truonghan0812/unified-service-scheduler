export type Config = {
  port: number;
  databaseUrl: string;
  logLevel: string;
  statementTimeoutMs: number;
  connectionTimeoutMs: number;
  poolMax: number;
  cacheTtlMs: number;
  maxAttempts: number;
  retryDelayMinMs: number;
  retryDelayMaxMs: number;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const config: Config = {
    port: intEnv(env, 'PORT', 3000, 0),
    databaseUrl: required(env, 'DATABASE_URL'),
    logLevel: env.LOG_LEVEL || 'info',
    statementTimeoutMs: intEnv(env, 'STATEMENT_TIMEOUT_MS', 5000, 0),
    connectionTimeoutMs: intEnv(env, 'CONNECTION_TIMEOUT_MS', 2000, 0),
    poolMax: intEnv(env, 'POOL_MAX', 10, 1),
    cacheTtlMs: intEnv(env, 'CACHE_TTL_MS', 300000, 0),
    maxAttempts: intEnv(env, 'MAX_ATTEMPTS', 4, 1),
    retryDelayMinMs: intEnv(env, 'RETRY_DELAY_MIN_MS', 10, 0),
    retryDelayMaxMs: intEnv(env, 'RETRY_DELAY_MAX_MS', 50, 0),
  };

  if (config.retryDelayMinMs > config.retryDelayMaxMs) {
    throw new Error('RETRY_DELAY_MIN_MS cannot be greater than RETRY_DELAY_MAX_MS');
  }

  return config;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (value === undefined || value.trim() === '') {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
}

function intEnv(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} must be an integer >= ${min}`);
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < min) {
    throw new Error(`${name} must be an integer >= ${min}`);
  }
  return parsed;
}
