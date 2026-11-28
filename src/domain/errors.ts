export type BookingOutcome =
  | 'confirmed'
  | 'idempotent_replay'
  | 'conflict'
  | 'dependency_failure'
  | 'internal_error';

export type AppErrorOptions = {
  outcome?: BookingOutcome;
  retries?: number;
};

export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly outcome?: BookingOutcome;
  readonly retries?: number;

  constructor(status: number, code: string, message: string, options: AppErrorOptions = {}) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.outcome = options.outcome;
    this.retries = options.retries;
  }
}
