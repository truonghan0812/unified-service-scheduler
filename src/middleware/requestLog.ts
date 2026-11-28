import type { RequestHandler } from 'express';
import type { Logger } from 'pino';

export function requestLog(logger: Logger): RequestHandler {
  return (req, res, next) => {
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
      const { correlationId, errorCode } = res.locals;
      logger.info(
        {
          correlationId,
          method: req.method,
          route: req.route ? `${req.baseUrl}${req.route.path}` : null,
          status: res.statusCode,
          durationMs: Math.round(durationMs * 10) / 10,
          ...(errorCode && { errorCode }),
        },
        'request',
      );
    });
    next();
  };
}
