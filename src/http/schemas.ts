import { z } from 'zod';
import type { BookCommand } from '../booking/bookingService';
import { AppError } from '../domain/errors';

const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

// Date accepts some impossible calendar values (for example 2026-02-30), so the parsed
// value must print back to the same date and time.
const startAtSchema = z
  .string()
  .regex(UTC_TIMESTAMP)
  .refine((value) => {
    const date = new Date(value);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19);
  })
  .transform((value) => new Date(value));

export const bookingBodySchema = z
  .object({
    customerId: z.uuid(),
    vehicleId: z.uuid(),
    dealershipId: z.uuid(),
    serviceTypeId: z.uuid(),
    startAt: startAtSchema,
  })
  .strict();

export const idempotencyKeySchema = z.object({ 'Idempotency-Key': z.string().max(255) });

export const appointmentRequestSchema = z.object({
  id: z.uuid(),
  'X-Customer-Id': z.uuid(),
});

export function parseBookCommand(idempotencyKey: string | undefined, body: unknown): BookCommand {
  if (idempotencyKey === undefined || idempotencyKey.trim() === '') {
    throw new AppError(400, 'MISSING_IDEMPOTENCY_KEY', 'The Idempotency-Key header is required');
  }
  const headers = idempotencyKeySchema.parse({ 'Idempotency-Key': idempotencyKey });
  const fields = bookingBodySchema.parse(body);
  return { idempotencyKey: headers['Idempotency-Key'], ...fields };
}

export function parseAppointmentRequest(
  id: unknown,
  customerId: string | undefined,
): { appointmentId: string; customerId: string } {
  const parsed = appointmentRequestSchema.parse({ id, 'X-Customer-Id': customerId });
  return { appointmentId: parsed.id, customerId: parsed['X-Customer-Id'] };
}
