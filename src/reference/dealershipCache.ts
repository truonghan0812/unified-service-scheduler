import type { PoolClient } from 'pg';
import type { DealershipRecord, ReferenceRepository } from '../repositories/referenceRepository';

type Entry = { value: DealershipRecord; expiresAt: number };

// Only dealerships that exist are cached. A miss always reads Postgres, so an unknown
// id is never remembered. Service types are not cached.
export class DealershipCache {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly references: Pick<ReferenceRepository, 'findDealership'>,
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  async get(client: PoolClient, id: string): Promise<DealershipRecord | undefined> {
    const entry = this.entries.get(id);
    if (entry !== undefined) {
      if (entry.expiresAt > this.now()) {
        return entry.value;
      }
      this.entries.delete(id);
    }

    const dealership = await this.references.findDealership(client, id);
    if (dealership !== undefined) {
      this.entries.set(id, { value: dealership, expiresAt: this.now() + this.ttlMs });
    }
    return dealership;
  }
}
