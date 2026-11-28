import type { ErrorRequestHandler, RequestHandler, Response } from 'express';
import type { Logger } from 'pino';
import { ZodError } from 'zod';
import { DatabaseUnavailableError } from '../db/databaseError';
import { safeError } from '../db/safeError';
import { AppError } from '../domain/errors';

export function notFound(): RequestHandler {
  return (_req, _res, next) => {
    next(new AppError(404, 'NOT_FOUND', 'Route not found'));
  };
}

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err, _req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }

    if (err instanceof AppError || err instanceof DatabaseUnavailableError) {
      sendError(res, err.status, err.code, err.message);
      return;
    }

    if (err instanceof ZodError) {
      sendError(res, 400, 'INVALID_INPUT', invalidInputMessage(err));
      return;
    }

    if (isBodyParserError(err)) {
      const message = err.type === 'entity.parse.failed' ? 'Request body is not valid JSON' : 'Request body could not be read';
      sendError(res, 400, 'INVALID_INPUT', message);
      return;
    }

    logger.error({ correlationId: res.locals.correlationId, error: safeError(err) }, 'unhandled error');
    sendError(res, 500, 'INTERNAL_ERROR', 'Internal error');
  };
}

function sendError(res: Response, status: number, code: string, message: string): void {
  res.locals.errorCode = code;
  res.status(status).json({ error: { code, message } });
}

function invalidInputMessage(err: ZodError): string {
  const fields = new Set<string>();
  for (const issue of err.issues) {
    if (issue.code === 'unrecognized_keys') {
      issue.keys.forEach((key) => fields.add(key));
    } else if (issue.path.length > 0) {
      fields.add(String(issue.path.join('.')));
    }
  }
  return fields.size > 0 ? `Invalid or unexpected fields: ${[...fields].join(', ')}` : 'Invalid request';
}

function isBodyParserError(err: unknown): err is { type: string } {
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  const { type, status, statusCode, expose } = err as {
    type?: unknown;
    status?: unknown;
    statusCode?: unknown;
    expose?: unknown;
  };
  const httpStatus = typeof status === 'number' ? status : statusCode;
  return (
    typeof type === 'string' &&
    typeof httpStatus === 'number' &&
    httpStatus >= 400 &&
    httpStatus < 500 &&
    expose === true
  );
}
