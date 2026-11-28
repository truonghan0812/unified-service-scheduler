import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

declare global {
  namespace Express {
    interface Locals {
      correlationId: string;
      errorCode?: string;
    }
  }
}

const MAX_LENGTH = 200;

export function correlationId(): RequestHandler {
  return (req, res, next) => {
    const sent = req.get('X-Request-Id');
    const id = sent !== undefined && sent.trim() !== '' && sent.length <= MAX_LENGTH ? sent : randomUUID();
    res.locals.correlationId = id;
    res.set('X-Request-Id', id);
    next();
  };
}
