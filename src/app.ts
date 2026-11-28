import express, { type Express } from 'express';
import type { Logger } from 'pino';
import type { Pool } from 'pg';
import { createBookingService } from './booking/bookingService';
import type { Config } from './config';
import { appointmentRoutes } from './http/appointmentRoutes';
import { healthRoutes } from './http/healthRoutes';
import { correlationId } from './middleware/correlationId';
import { errorHandler, notFound } from './middleware/errorHandler';
import { requestLog } from './middleware/requestLog';
import { DealershipCache } from './reference/dealershipCache';
import { referenceRepository } from './repositories/referenceRepository';

export function createApp(config: Config, pool: Pool, logger: Logger): Express {
  const dealershipCache = new DealershipCache(referenceRepository, config.cacheTtlMs);
  const bookingService = createBookingService(config, pool, logger, dealershipCache);

  const app = express();
  app.disable('x-powered-by');
  app.use(correlationId());
  app.use(requestLog(logger));
  app.use(express.json());
  app.use(healthRoutes(pool));
  app.use(appointmentRoutes(bookingService));
  app.use(notFound());
  app.use(errorHandler(logger));
  return app;
}
