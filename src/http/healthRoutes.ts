import { Router } from 'express';
import type { Pool } from 'pg';
import { mapDatabaseError } from '../db/databaseError';

export function healthRoutes(pool: Pool): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  router.get('/ready', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
    } catch (err) {
      throw mapDatabaseError(err);
    }
    res.status(200).json({ status: 'ok' });
  });

  return router;
}
