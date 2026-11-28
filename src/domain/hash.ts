import { createHash } from 'node:crypto';

export type HashedBookingFields = {
  customerId: string;
  vehicleId: string;
  dealershipId: string;
  serviceTypeId: string;
  startAt: Date;
};

export function requestHash(command: HashedBookingFields): string {
  // Key order is fixed here, so the order of fields in the HTTP body cannot change the hash.
  const canonical = JSON.stringify({
    customerId: command.customerId,
    dealershipId: command.dealershipId,
    serviceTypeId: command.serviceTypeId,
    startAt: command.startAt.toISOString(),
    vehicleId: command.vehicleId,
  });
  return createHash('sha256').update(canonical).digest('hex');
}
