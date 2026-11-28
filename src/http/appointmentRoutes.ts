import { Router } from 'express';
import type { BookingService } from '../booking/bookingService';
import { parseAppointmentRequest, parseBookCommand } from './schemas';

export function appointmentRoutes(bookingService: BookingService): Router {
  const router = Router();

  router.post('/appointments', async (req, res) => {
    const command = parseBookCommand(req.get('Idempotency-Key'), req.body);
    const result = await bookingService.book(command, res.locals.correlationId);
    res.status(result.status).json(result.body);
  });

  router.get('/appointments/:id', async (req, res) => {
    const { appointmentId, customerId } = parseAppointmentRequest(req.params.id, req.get('X-Customer-Id'));
    const appointment = await bookingService.get(appointmentId, customerId);
    res.status(200).json(appointment);
  });

  router.post('/appointments/:id/cancel', async (req, res) => {
    const { appointmentId, customerId } = parseAppointmentRequest(req.params.id, req.get('X-Customer-Id'));
    const appointment = await bookingService.cancel(appointmentId, customerId);
    res.status(200).json(appointment);
  });

  return router;
}
