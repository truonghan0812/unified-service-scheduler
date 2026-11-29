# Unified Service Scheduler: System Design Document

## 1. Overview

The Unified Service Scheduler replaces manual booking at dealerships. A customer asks for a service appointment for a vehicle, a service type, a dealership, and a start time. The system confirms the booking only if a service bay and a qualified technician are both free for the whole service duration. It then stores an appointment that links the customer, vehicle, technician, and bay.

This submission implements the backend: a REST API in Node.js with PostgreSQL. The client is mocked with an OpenAPI specification and cURL examples.

PostgreSQL exclusion constraints reject an overlapping bay, technician, or vehicle. The API keeps no booking state of its own, so more than one instance can run.

### Scope

In scope:

- A customer books a service appointment. The dealership assigns a free service bay and a technician qualified for that service. The customer does not choose either one.
- If no bay and qualified technician are both free for the full service, the booking is declined with a clear reason. Other times are not offered.
- A customer can look up an appointment they have already made. A customer cannot see or cancel anyone else's appointment.
- A customer can cancel an appointment. The bay, the technician, and the vehicle are then free for someone else.
- If the same booking is submitted more than once, for example after a slow response, the customer receives the original confirmation and is not booked a second time. Booking again after a cancellation is a new booking.

Out of scope for this assignment:

- Sign-in, and separate access for service advisors or staff
- Keeping dealerships, bays, technicians, customers, vehicles, and service types up to date. These are loaded as starting data.
- Different opening hours or local time zones for each dealership
- Technician shifts, breaks, time off, and bays closed for maintenance
- Confirmation by email or text, calendar invites, and payment
- Moving an appointment, waiting lists, and recording a no-show
- A job that deletes idempotency keys older than 24 hours. How a key is honored is in section 4.
- Checking the vehicle for overlap before the insert. The insert finds it (section 6).
- A fixed start-time grid. Any start time is accepted.
- Showing which times are free before the customer books
- Offering up to three later times when nothing is free. This waits on the free-times list.

### Assumptions

- A single actor: the customer.
- Technicians and bays are independent. Any qualified technician can work in any free bay at the same dealership.
- Each service type has a fixed duration and one required qualification.
- Reference data is seeded.
- The customer sends any start time in ISO 8601 UTC. An 08:07 start for a 90-minute job leaves 08:00 to 08:07 unused. This is accepted. The capacity model treats full bays as an upper bound.
- Every dealership uses the same opening hours, 08:00 to 17:00 UTC. The whole appointment must fit inside them.
- Every dealership is open seven days a week. The capacity model uses that calendar.
- The customer sends their customer id on every call. This is not sign-in. It only stops one customer from reading or cancelling another customer's appointment.
- A vehicle cannot have two overlapping confirmed appointments.
- A booking is confirmed immediately or rejected. There is no pending state.

## 2. Architecture

```mermaid
flowchart LR
  Client["Client: cURL, OpenAPI, test harness"] --> LB["Load balancer"]
  LB --> API1["API instance 1: Node.js, Express"]
  LB --> APIN["API instance N: Node.js, Express"]
  API1 --> Pool1["pg connection pool"]
  API1 --> Logs["Structured logs to stdout"]
  APIN --> Logs
  APIN --> PoolN["pg connection pool"]
  Pool1 --> Primary[("PostgreSQL primary")]
  PoolN --> Primary
  Primary -. "future: streaming replication" .-> Replica[("Read replica")]
```

Only one API instance and one database are run for the assignment. The load balancer, second instance, and replica show how the same design scales. No code changes are needed to add them.

### Code layers inside one API instance

```mermaid
flowchart TD
  Middleware["Middleware: correlation id, logging, errors"] --> Routes["Routes: HTTP, validation, status codes"]
  Routes --> BookingService["Booking service: business rules"]
  BookingService --> Repositories["Repositories: SQL only"]
  Repositories --> DB[("PostgreSQL")]
```

## 3. Components

- **Client (mocked).** cURL examples, the OpenAPI spec, and the integration tests act as the client. No frontend is built.
- **Load balancer (design only).** Spreads requests across API instances. It uses `/ready` to stop sending traffic to an instance that cannot reach the database.
- **API instance.** A stateless Node.js Express service. It keeps no booking state in memory, so any instance can serve any request.
  - **Middleware.** Assigns a correlation id, writes one structured log line per request, and maps errors to HTTP responses.
  - **Routes.** Parse and validate the request with zod, call the service, and return JSON.
  - **Booking service.** Applies the rules: opening hours, vehicle ownership, technician qualification, service duration, picking a free pair, and retrying on a collision. It has no HTTP code, so it can be unit tested.
  - **Reference data cache.** A small in-memory map with a short TTL (for example 5 minutes) for dealerships, which every booking reads. It holds seeded, rarely changing data only. It never holds bookings, bay availability, technician availability, or the service duration that sets an appointment's end time. That duration is read from the database inside the booking transaction.
  - **Repositories.** Plain SQL through node-postgres. They are the only code that talks to the database.
- **PostgreSQL primary.** Stores all data and enforces the no-overlap rule with exclusion constraints. It is the single source of truth for who holds a bay, a technician, or a vehicle at a given time.
- **Read replica (design only).** Would take only the stretch availability listing. Confirms and get-by-id stay on the primary, so a customer who has just booked can look the appointment up.

## 4. Data model

```mermaid
erDiagram
  CUSTOMER ||--o{ VEHICLE : owns
  APPOINTMENT ||--o| IDEMPOTENCY_KEY : created_by
  DEALERSHIP ||--o{ BAY : has
  DEALERSHIP ||--o{ TECHNICIAN : employs
```

The appointment table holds the booking rule. Overlap is stopped by the exclusion constraints. Wrong pairings are stopped by composite foreign keys: a bay or technician must belong to the appointment's dealership, and a vehicle must belong to the appointment's customer.

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Targets for the composite foreign keys below
ALTER TABLE bay        ADD CONSTRAINT bay_id_dealership        UNIQUE (id, dealership_id);
ALTER TABLE technician ADD CONSTRAINT technician_id_dealership UNIQUE (id, dealership_id);
ALTER TABLE vehicle    ADD CONSTRAINT vehicle_id_customer      UNIQUE (id, customer_id);

CREATE TABLE appointment (
  id              uuid PRIMARY KEY,
  customer_id     uuid NOT NULL REFERENCES customer(id),
  vehicle_id      uuid NOT NULL,
  dealership_id   uuid NOT NULL REFERENCES dealership(id),
  service_type_id uuid NOT NULL REFERENCES service_type(id),
  bay_id          uuid NOT NULL,
  technician_id   uuid NOT NULL,
  start_at        timestamptz NOT NULL,
  end_at          timestamptz NOT NULL,
  status          text NOT NULL CHECK (status IN ('CONFIRMED', 'CANCELLED')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (end_at > start_at),

  FOREIGN KEY (bay_id, dealership_id)        REFERENCES bay (id, dealership_id),
  FOREIGN KEY (technician_id, dealership_id) REFERENCES technician (id, dealership_id),
  FOREIGN KEY (vehicle_id, customer_id)      REFERENCES vehicle (id, customer_id),

  CONSTRAINT appointment_no_bay_overlap
    EXCLUDE USING gist (bay_id WITH =, tstzrange(start_at, end_at) WITH &&)
    WHERE (status = 'CONFIRMED'),
  CONSTRAINT appointment_no_technician_overlap
    EXCLUDE USING gist (technician_id WITH =, tstzrange(start_at, end_at) WITH &&)
    WHERE (status = 'CONFIRMED'),
  CONSTRAINT appointment_no_vehicle_overlap
    EXCLUDE USING gist (vehicle_id WITH =, tstzrange(start_at, end_at) WITH &&)
    WHERE (status = 'CONFIRMED')
);

CREATE INDEX appointment_dealership_time
  ON appointment USING gist (dealership_id, tstzrange(start_at, end_at))
  WHERE status = 'CONFIRMED';

CREATE TABLE idempotency_key (
  key             text PRIMARY KEY,
  request_hash    text NOT NULL,
  appointment_id  uuid NOT NULL REFERENCES appointment(id),
  response_status smallint NOT NULL,
  response_body   json NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idempotency_key_created_at ON idempotency_key (created_at);
```

`tstzrange(start, end)` is half-open, so a booking ending at 10:00 does not conflict with one starting at 10:00. Cancelled rows are outside the constraints, so cancelling frees the resources.

The constraints do not check that `end_at - start_at` equals the service duration. The booking service enforces that: it reads the service type inside the booking transaction and computes `end_at` from it. A test covers it.

The idempotency row stores the reply to the original booking: the status code and the body. The body is stored as `json`, not `jsonb`, so a replay returns the original text exactly, including field order; nothing reads fields inside it. A repeat with the same key and the same body returns that stored reply and does not read the appointment, so a later cancel cannot change it. A repeat with the same key and a different body is `422`. The key is written only in the transaction that commits the appointment. A `400` or `409` leaves no key, so the same key can succeed later once a bay is free. The key is also looked up again before a `409` is returned, so a same-key request that loses the race to its twin gets the stored reply.

A key is honored for as long as its row exists. The booking flow does not check the key's age. A cleanup job that deletes rows older than 24 hours, using `created_at`, is what would expire keys. That job is not built. Until it exists, reusing an old key replays the old reply, and a new booking needs a new key. Cancel does not change the row. Booking again after a cancel is a new booking and needs a new `Idempotency-Key`.

## 5. API

Every error has the same body: `{ "error": { "code": "...", "message": "..." } }`. The `code` is stable so a client can decide whether to retry.

Times are UTC and end in `Z`. Replies always include milliseconds, for example `2026-11-28T09:00:00.000Z`.

- `POST /appointments` with headers `Idempotency-Key` (required) and body `{ customerId, vehicleId, dealershipId, serviceTypeId, startAt }`
  - `201` with the appointment. A repeat with the same key and the same body returns the original `201` and body, exactly as first sent (section 4).
  - `400` bad request, with one of these codes. Do not retry unchanged.
    - `MISSING_IDEMPOTENCY_KEY`: the header is absent or blank. Nothing is saved.
    - `INVALID_INPUT`: a field is missing or malformed, or the `Idempotency-Key` header is longer than 255 characters.
    - `OUTSIDE_HOURS`: the whole service does not fit inside opening hours.
    - `VEHICLE_NOT_OWNED`: the vehicle does not belong to the customer.
  - `404` unknown customer, vehicle, dealership, or service type
  - `409` the request is valid but cannot be satisfied right now. A different time may work.
    - `NO_CAPACITY`: no free bay and qualified technician for the whole service.
    - `VEHICLE_OVERLAP`: the vehicle already has a confirmed appointment that overlaps.
  - `422` `IDEMPOTENCY_KEY_REUSED`: the same key was sent with a different body
  - `500` `INTERNAL_ERROR`: an unexpected error. Nothing is saved. Do not retry.
  - `503` `UNAVAILABLE`: the database cannot be reached. Retry with the same key.
  - Suggested start times are not built.
- `GET /appointments/{id}` with header `X-Customer-Id`. Returns `200`, or `404` if the appointment does not exist or belongs to another customer. A missing or malformed header, or an id that is not a UUID, is `400` `INVALID_INPUT`. `500` and `503` are as for booking.
- `POST /appointments/{id}/cancel` with header `X-Customer-Id`. Returns `200` with status `CANCELLED`, or `404` if the appointment does not exist or belongs to another customer. A missing or malformed header, or an id that is not a UUID, is `400` `INVALID_INPUT`. `500` and `503` are as for booking. Cancelling twice returns the same record.
- `GET /health` reports the process is up.
- `GET /ready` reports whether the database is reachable: `200`, or `503` `UNAVAILABLE`. Any other error is `500` `INTERNAL_ERROR`.
- Any other route is `404` `NOT_FOUND`.

The `404` for another customer's appointment is the same as for one that does not exist, so an id cannot be used to find out what exists. `X-Customer-Id` is not sign-in. Real authentication is not built.

## 6. Data flow

### Booking

The diagram is the happy path and the three main branches. Validation errors, unknown ids, vehicle overlap, and unexpected SQL errors are in the steps below.

```mermaid
sequenceDiagram
  participant Client
  participant API
  participant BookingService as Booking service
  participant PostgreSQL

  Client->>API: POST /appointments with Idempotency-Key
  API->>API: Correlation id, validate header and body
  API->>BookingService: book(request)
  BookingService->>PostgreSQL: Look up idempotency key

  alt Same key and same body
    PostgreSQL-->>BookingService: Stored status and body
    API-->>Client: Original 201 and body
  else New key
    BookingService->>PostgreSQL: BEGIN
    BookingService->>PostgreSQL: Load rows, check hours and ownership
    BookingService->>PostgreSQL: Find free bays and qualified technicians
    alt No free pair
      BookingService->>PostgreSQL: ROLLBACK
      API-->>Client: 409 NO_CAPACITY
    else 40P01 during the reads
      BookingService->>PostgreSQL: ROLLBACK
      BookingService->>BookingService: Retry from BEGIN, up to 3 times
    else Pair found
      BookingService->>PostgreSQL: INSERT appointment and idempotency key
      alt Insert succeeds
        BookingService->>PostgreSQL: COMMIT
        API-->>Client: 201 Created
      else 23P01 or 40P01
        BookingService->>PostgreSQL: ROLLBACK
        BookingService->>BookingService: Retry from BEGIN, up to 3 times
        API-->>Client: 409 when retries run out
      end
    end
  end
```

Step by step:

1. The middleware gives the request a correlation id and logs it.
2. The route validates the body with zod and requires the `Idempotency-Key` header. A missing header is a `400` and nothing is saved.
3. The service checks the idempotency key. The request body is put in a fixed form first, with fields in sorted order, and then hashed, so the same booking with fields in a different order still matches.
   - Same key and same hash: return the stored reply (section 4). The key's age is not checked.
   - Same key and a different hash: `422 IDEMPOTENCY_KEY_REUSED`.
4. Inside one transaction, the service loads the customer, the vehicle, and the service type from the database, and the dealership from the reference data cache (from the database on a cache miss). If any of the four does not exist, the answer is `404`. The service type gives the duration and the required qualification. The service computes `end = start + duration`, and checks opening hours and that the vehicle belongs to the customer. Opening hours and ownership failures are `400` (`OUTSIDE_HOURS`, `VEHICLE_NOT_OWNED`). Each of these ends the transaction.
5. The repository finds bays at that dealership with no overlapping confirmed appointment, and technicians at that dealership with the qualification and no overlapping confirmed appointment. Both searches use the same GIST indexes as the exclusion constraints. If either list is empty, the service looks up the idempotency key again. If the key is now found, return the stored reply. If it is not, the answer is `409 NO_CAPACITY`.
6. The service picks the lowest-id free bay and the lowest-id free technician, skipping any bay or technician that lost earlier in this same request. In the same transaction it inserts the appointment, builds the reply from the saved row, and inserts the idempotency key together with that reply. The search is a guess. The exclusion constraints on the insert are the guarantee, so the transaction can run at `READ COMMITTED` without locking whole tables.
7. If the insert fails, the service rolls back and looks up the idempotency key again. Two requests with the same key can pass the first lookup together. The loser then hits an exclusion constraint or the key's primary key (`23505`, `idempotency_key_pkey`) once the winner commits. Postgres reports only one of those errors, and the order is not something the design relies on. If the key is now found, return the stored reply. If it is not:
   - A bay or technician exclusion constraint (`23P01`), or a deadlock (`40P01`), either between two inserts or during the reads in steps 4 and 5. The service takes a clean connection and repeats from the start of the transaction, with a fresh search. After `appointment_no_bay_overlap` it skips the bay that was taken. After `appointment_no_technician_overlap` it skips the technician that was taken. In both cases the other resource stays in play. A deadlock (`40P01`) carries no constraint name, so the retry runs a fresh search with nothing extra skipped. The service allows up to 3 retries after the first attempt, so at most 4 attempts in all, with a short random delay between them (for example 10 to 50 ms, so that two losers do not collide again at the same moment). After that it returns `409 NO_CAPACITY`.
   - The vehicle exclusion constraint (`appointment_no_vehicle_overlap`, also `23P01`). This is not retried, because a different bay will not help. The answer is `409 VEHICLE_OVERLAP`. A vehicle overlap is detected only at insert. In the rare case where bay or technician collisions use up the retries first, the reply can be `NO_CAPACITY` instead. Checking the vehicle before the insert is not built.
   - Any other SQL error, for example a foreign-key violation (`23503`). It is not retried. The answer is `500 INTERNAL_ERROR` (see the failure path).
8. On commit, the API returns `201` with the saved appointment.
9. The booking service logs one outcome per booking, using the names in section 9, with the number of retries used:
   - `confirmed`: the `201` after a commit.
   - `idempotent_replay`: a stored reply was returned, at step 3, after step 5, or after step 7.
   - `conflict`: a `409`.
   - `dependency_failure`: a `503`.
   - `internal_error`: a `500`.
   - A `400`, `404`, or `422` has no outcome name. It appears only in the request log line, with its status and reason code.

What runs where:

- Outside the transaction: steps 1 to 3. Validation, the key lookup, and a stored-reply replay never open a transaction.
- Inside one transaction: steps 4 to 8, from `BEGIN` to `COMMIT` or `ROLLBACK`. The appointment and its idempotency key are saved together or not at all.
- A retry in step 7 starts a new transaction and repeats steps 4 to 6. Only steps 1 to 3 run once per request.

The `201` body is the saved appointment, which is also the reply stored with the key:

```json
{
  "id": "uuid",
  "customerId": "uuid",
  "vehicleId": "uuid",
  "dealershipId": "uuid",
  "serviceTypeId": "uuid",
  "bayId": "uuid",
  "technicianId": "uuid",
  "startAt": "2026-11-28T09:00:00.000Z",
  "endAt": "2026-11-28T10:30:00.000Z",
  "status": "CONFIRMED",
  "createdAt": "2026-11-24T05:04:00.000Z"
}
```

If the connection is lost after the `COMMIT` was sent but before the client got the answer, the client retries with the same key. If the commit went through, step 3 returns the stored reply. If it did not, the booking runs again as a new request. Either way there is one appointment.

### Cancel

1. `UPDATE appointment SET status = 'CANCELLED' WHERE id = $1 AND customer_id = $2 AND status = 'CONFIRMED'`, where `$2` is the `X-Customer-Id` header.
2. If no row changed, the service reads the appointment by id and customer. If it exists and is already cancelled, the same record is returned. If it does not exist, or belongs to another customer, the answer is `404`.
3. The bay, technician, and vehicle are free immediately, because the constraints only consider confirmed rows.
4. The API returns `200` with the appointment, in the same shape as the booking reply, with `status` set to `CANCELLED`.

A missing `X-Customer-Id` header is a `400` and nothing is changed. Cancel does not change the idempotency key (section 4).

### Get

1. `SELECT * FROM appointment WHERE id = $1 AND customer_id = $2`, where `$2` is the `X-Customer-Id` header.
2. One row: `200` with the appointment, in the same shape as the booking reply, with its current `status`. No row, whether the appointment does not exist or belongs to another customer: `404`.
3. The read goes to the primary, so a customer who has just booked always finds the appointment. A missing header is a `400`.

### Failure path

- The statement timeout is 5 seconds, far above a normal booking transaction of about 20 ms. It has to cover the wait when another insert holds a lock on the same bay or technician. A timeout that is too short would turn ordinary contention into a false `503`.
- A connection that cannot be obtained in time, a database that cannot be reached, or a statement that hits the timeout (`57014`) returns `503 UNAVAILABLE`. These are not retried inside the request.
- Any SQL error that is not handled above, for example a foreign-key violation (`23503`), which would mean a bug in how the pair was picked, returns `500 INTERNAL_ERROR`. The transaction is rolled back, the error is logged at error level with the correlation id, and nothing is saved, including the key. The client should not retry it, because the same request would fail the same way.
- A failed transaction is rolled back, so there is never a half-written appointment.
- The API never returns `201` unless the commit succeeded.

## 7. Non-functional design

### Built in the code

The booking rules are in sections 4 to 6. Integration tests against real Postgres cover them:

- **Race test.** Two bookings for the last free pair at the same time. Exactly one is confirmed.
- **Rule tests.** A replay after a cancel still returns the original confirmed reply. A missing `Idempotency-Key` is a 400. A booking outside opening hours is a 400, and a full day is a 409. A bay from another dealership, a vehicle of another customer, and an end time that does not match the service duration are all rejected. Get and cancel return 404 for another customer.

### Design only (next steps)

- **Dealership as the partition key.** Every query is scoped by dealership and indexed on dealership and time range. If one database becomes the limit, data is partitioned by dealership. Bookings never cross dealerships, so the partition never splits a booking.
- **Read replica for the free-times list.** The availability listing can move to a replica once reads dominate. Confirms and get-by-id stay on the primary.
- **Redundant instances and failover.** Several API instances across availability zones, and managed Postgres with a standby, automatic failover, and point-in-time backups. Graceful shutdown and rate limiting would be added before real traffic.
- **Cache availability only after measurement.** The free-times cache in the scaling list waits until that read is measured as hot. Confirms stay uncached.
- **Target latency.** p95 booking under 300 ms with seeded data. Not load tested in this assignment.

### CAP: consistency on the booking path

The booking path chooses consistency over availability. One PostgreSQL primary is the authority for who holds a bay, a technician, or a vehicle.

If the API cannot reach that primary, it returns 503. A booking is accepted only when the primary can prove the slot is free. A future replica may serve a stale free-times list. That can cause a 409 on confirm. Confirms stay on the primary. There are no multi-master writes.

### Capacity model (global scale)

The assignment runs at small scale, with one region, UTC opening hours, and seeded data. This section sizes the same design for a global brand. The numbers are estimates, not measurements. A load test is not built.

#### Premises

- 10,000 dealerships, each with 10 bays and 15 technicians.
- An average service is 1.5 hours, so a bay fits about 6 appointments a day.
- Dealerships are open seven days a week. Bookings are made at any hour. The service itself happens during opening hours.
- 40 percent of weekly bookings are made on Saturday and Sunday. Bookings are for future days, so a day can take more bookings than a bay can serve that day.
- The busiest hour is 10 percent of that weekend day. A campaign multiplies that hour by about 10. The peak includes requests that end in a 409.
- Customers look up or check appointments about 10 times for every booking.
- Gaps from free-form start times are not subtracted, so the appointment totals are an upper bound and the load estimate stays on the high side.

**Appointments a day.** 10,000 dealerships × 10 bays × about 6 appointments a day = 600,000 appointments a day.

**Appointments a week.** 600,000 × 7 days ≈ 4.2 million a week.

**Weekend day.** 4.2 million × 0.4 = 1.68 million over 2 days. 1.68 million / 2 = 840,000 a day.

**Busiest hour.** 840,000 × 0.10 = 84,000 an hour. 84,000 / 3,600 ≈ 23 a second.

**Design peak.** 23 × about 10 ≈ 230 a second, rounded to 250 booking requests a second.

**Reads at peak.** 250 × 10 = 2,500 reads a second.

#### Database work per booking

One booking runs about six short statements: the idempotency lookup, the service type and vehicle load, the free-bay search, the free-technician search, the appointment insert, and the idempotency insert. Each search looks at one bay or technician at a time and a time range, through the same GiST indexes as the exclusion constraints, so it touches only that dealership's rows.

**Booking CPU.** 5 ms = 0.005 s per booking. 250 × 0.005 = 1.25 cores.

**Read CPU.** About 1 ms = 0.001 s. 2,500 × 0.001 = 2.5 cores. The reference data cache removes the dealership lookup from that total.

**Headroom.** 1.25 + 2.5 = 3.75, about 4 of 16 cores on a large primary, about four times headroom.

#### Connections

**In flight.** By Little's law, open at one instant = arrivals per second × seconds each one stays open. Bookings: 250 × 0.020 s = 5 open transactions. Reads: 2,500 × 0.005 s = 12.5, about 13 open reads.

**Pool.** 10 to 20 connections per API instance. With the 9 instances below, 9 × 20 = 180, under 200. Postgres handles this without PgBouncer. PgBouncer is needed only once there are many more instances.

#### API instances

One Node.js instance is assumed to handle 500 requests a second with p95 under 100 ms, because the work waits on I/O and uses little CPU. The load test would confirm this number.

**Peak requests.** 250 + 2,500 = 2,750 requests a second.

**Instances.** 2,750 / 500 = 5.5, so 6 at peak. Run 9, three in each of three availability zones.

**One zone lost.** 9 − 3 = 6 instances. 6 × 500 = 3,000 requests a second against a 2,750 peak. (3,000 − 2,750) / 2,750 ≈ 9 percent spare. A lost zone during a campaign is the tightest point in this design.

#### Contention between customers

**Per dealership.** 250 / 10,000 = 0.025 bookings a second. A dealership at 50 times the average: 0.025 × 50 = 1.25, about 1 a second.

Two requests collide only when they are at the same dealership, overlap in time, and need the last free bay or technician. At about 1 request a second per dealership, that is rare. The retry limit of 3 covers it.

The exclusion constraint checks only rows for the same bay, technician, or vehicle, so its cost does not grow with the size of the whole table.

#### Storage

**Appointments.** About 1 KB per appointment, with its indexes. 600,000/day × 1 KB = 0.6 GB/day. 0.6 × 365 ≈ 220 GB/year.

**Idempotency rows.** A few hundred bytes each, kept until the cleanup job exists (section 4).

One Postgres primary holds the appointments for the first one to two years.

#### Failure headroom

- Losing one API instance or one zone: the remaining instances still cover peak, as shown above, though with little spare after a full zone is lost.
- Database failover: about 30 to 60 seconds of 503 responses while the standby takes over. Clients retry with the same idempotency key, so a retry cannot create a duplicate booking.
- A spike above the design peak would return 429 once rate limiting exists. Rate limiting is not built. In this assignment, overload or database trouble returns 503.

#### What breaks first, and the fix

A single primary in one region, once traffic or storage grows past the numbers above, or once latency from other continents is too high. The fix is the cell design below.

### Scaling improvements for global scope (below the line)

Not built in this assignment. Each step keeps the same booking rule: one database decides for one dealership.

A recall across many countries is why regional cells exist. Bookings are spread across dealerships, and each dealership is written only to its home region, so those requests no longer share one primary. Partitioning by dealership is the later split inside one region. A recall of one dealership is the case those splits do not absorb. Every confirm still goes to that dealership's one database, and about ten bays are still the limit. Full bays return 409. A flood the database cannot serve returns 503 today, and 429 once rate limiting exists. The waiting queue stays behind rate limiting. None of this is built.

- **Regional cells.** Each dealership has a home region, and its bookings are written only to that region's Postgres. This removes cross-continent latency and spreads writes across regions. A booking never involves two dealerships, so it never needs two regions, and each cell stays strongly consistent without multi-master writes.
- **Partitioning inside a region.** Partition the appointment table by `dealership_id` once a regional database grows too large. Each exclusion constraint adds `dealership_id WITH =` so it can apply per partition (PostgreSQL 17 and later). A bay and a technician belong to one dealership, so the rule does not change.
- **Archive past appointments.** Move appointments older than a set period to cheaper storage so the live table stays small.
- **Read replicas per region.** The free-times list reads from replicas. Confirms and get-by-id stay on the primary.
- **Shared and edge caching.** Redis is not built. This assignment uses a per-instance in-memory dealership cache only. The two Redis uses below speed reads only. They do not speed `POST /appointments` and do not replace confirm. Confirms are never cached, and the Postgres exclusion constraints stay the double-booking guarantee. A CDN can cache free-time lists at the edge.
  - **Free times.** Once the free-times list (`GET /availability`) exists, and that read is measured as hot, cache its result in Redis per dealership, service type, and date for about 30 seconds. A stale read can cause a 409 and cannot double-book.
  - **Shared reference data.** When a full in-memory copy of dealerships on every instance is wasteful, keep one shared copy in Redis. Service duration stays a read inside the booking transaction, so a cached duration cannot set the end time.
<!-- [SCROLL GAP BETWEEN 20261127_074515.jpg AND 20261127_074521.jpg: ~2 bullets clipped, partially visible as "... with PgBouncer once instance counts grow." and "... spikes exceed ..."] -->
- **Load test.** A k6 or autocannon script at 2 to 3 times peak that reports p95 latency and the conflict rate, to confirm the estimates above.

## 8. Technology choices

- **Node.js with TypeScript.** Node.js is a choice, not a requirement. The service is I/O-bound, because it mostly waits on Postgres, which fits Node's async model. `pg` and zod are mature libraries. TypeScript catches wrong ids and missing fields at compile time, which matters for a model with many foreign keys.
- **Express.** Widely known, small, and easy for a reviewer to read. The service has five routes, so a heavier framework adds little.
- **PostgreSQL.** Exclusion constraints on time ranges (`btree_gist`, `tstzrange`) enforce no-overlap in the database, which is the core requirement. Transactions make the confirm atomic.
- **node-postgres (`pg`) with plain SQL.** The overlap rule is a Postgres exclusion constraint, the free-bay search uses `&&`, and the retry reads `err.code` (`23P01`, `40P01`, `23505`) plus the constraint name. Prisma and TypeORM cannot declare those constraints, and they often wrap the error codes, so the constraints and the overlap query would be raw SQL anyway. Hand-written SQL is acceptable for about a dozen queries. Zod and TypeScript cover the types.
- **node-pg-migrate.** Versioned SQL migrations, including the `btree_gist` extension and the constraints.
- **zod.** Request validation with types shared with TypeScript.
- **pino.** Fast structured JSON logging with a correlation id on every line.
- **Jest and supertest.** Unit tests for the booking service, and HTTP integration tests against a real Postgres. Testing against real Postgres is needed because the constraints are the logic being tested.
- **Docker Compose.** One command starts the API and Postgres for a reviewer.
- **OpenAPI 3 and cURL.** The required client mock for a backend submission.

## 9. Observability

### Logging (built)

- pino writes JSON to stdout, one line per request: correlation id, method, route, status, and duration.
- The booking service logs the outcome: `confirmed`, `conflict`, `idempotent_replay`, `dependency_failure`, or `internal_error`, plus the number of retries. An `internal_error` is logged at error level with the correlation id.
- Logs include ids only. Customer names, contact details, and vehicle registration are not logged.
- A client can send `X-Request-Id`. If it does not, the API creates one and returns it in the response header.

### Metrics (design)

Exposed at `/metrics` in Prometheus format if added later:

- Request count, error count, and latency by route
- Bookings by outcome: confirmed, conflict, idempotent replay, dependency failure, internal error
- Retry count on exclusion violations, which shows contention
- Connection pool in use and waiting

Alerts would watch the 5xx rate, p95 booking latency, and a rising conflict rate at one dealership.

### Tracing (design)

- OpenTelemetry with one trace per request, from the Express handler into each SQL span.
- The trace carries the same correlation id as the logs, so one booking can be followed across logs and traces.
- Most useful for slow bookings: it shows whether time went to the availability search, the insert, or retries.

## 10. Considered and deferred

These options came from an outside design review. Each was judged against this problem: contention is per bay or technician at one time, there is no payment step, and a booking confirms or fails immediately.

- **Redis distributed lock for bays and technicians. Not used.**
  - The Postgres exclusion constraints already guarantee no overlap across instances, and the database is the stronger authority.
  - A Redis lock is a second source of truth. A TTL can expire while a request is still running, and a Redis failover can lose locks. Making that safe needs fencing tokens, and the database constraint would still be needed underneath.
  - It adds a dependency and a new failure mode: what should booking do when Redis is down? Today the only dependency is Postgres, and the answer is 503.
- **Tentative hold with a TTL (two-phase booking). Deferred.**
  - The brief verifies availability before confirming and creates the record on success. There is no payment or review step that would keep a hold open for minutes.
  - If a hold is needed later, it can live in Postgres: a `HELD` status with `expires_at`, included in the same exclusion constraints, with expired holds moved to `EXPIRED` inside the booking transaction. No second datastore is needed.
- **Virtual waiting queue. Deferred.**
  - It protects a database from a flash-sale spike on one hot resource. Car-service booking volume is low, and a spike is spread across many dealerships, bays, and times.
  - The first step for a traffic spike is rate limiting and load shedding with a 429 or 503 and `Retry-After`. A queue and a worker are justified only if measured load shows it.
- **Shared cache for reference data. Not used in this assignment.** This assignment uses the in-memory cache (section 3). A later read-only Redis is in the scaling list. A Redis lock stays rejected.
- **Strong consistency for booking, high availability for browsing. Adopted.** Confirms need the primary. A free-times list can move to a replica (section 7).

## 11. How GenAI was used in the design phase

An AI assistant was used as a design partner. Decisions were made by me, and each AI suggestion was checked against the brief.

- **Setting standards first.** Before asking for options, I gave the assistant the rules every suggestion had to meet: ACID for a booking, consistency over availability on the booking path, fail closed, and no booking that crosses dealerships. Suggestions that broke a rule were rejected.
- **Reviewing the brief.** The AI read the challenge and listed gaps: missing acceptance criteria, unclear technician qualification, service duration, concurrency, and an appointment record missing time and status.
- **Turning gaps into assumptions.** The gaps became a numbered list of assumptions. I confirmed or changed each one, for example customer-only access, independent technicians and bays, automatic assignment, no slot grid, and fixed UTC opening hours.
- **Scoping for one week.** The AI proposed a scope and schedule. I moved the availability listing to a stretch goal and simplified opening hours to keep the core deliverable within the week.
- **Choosing the core mechanism.** The AI compared enforcing no-overlap in application code with enforcing it in the database. I chose Postgres exclusion constraints because the guarantee holds across instances and under a race.
- **Evaluating outside feedback.** A reviewer suggested a Redis hold, a Redis lock, a waiting queue, and read caching. The AI helped compare each with this problem and with the one-week limit. I kept the small in-memory reference cache and recorded the rest in section 10 with reasons.
- **Independent design review.** A second AI session reviewed the brief against this document and raised findings. I adopted seven: replaying the stored reply on a retry, checking the customer on get and cancel, separating 400 from 409 with reason codes, a stricter idempotency contract, composite foreign keys, a retry that handles deadlocks and skips the bay or technician that was taken, and a consistent time and capacity model. I chose to keep any start time, treat a fixed grid as not built, and treat all seven days as service days.
- **Naming non-functional decisions.** The AI helped name each decision clearly, such as idempotency, fail closed, and CAP consistency, and separate what is built from what is design only.
- **Where the AI was wrong or overreached.** 
  - It first proposed Redis lock, which solved problems this system does not have (section 10).
  - It treated deadlocks like exclusion conflicts. A deadlock does not name the resource, so the retry skips nothing.
  - Its first test fixture launched requests concurrently but did not coordinate them at the availability-check/insert step. The requests could run sequentially, so a passing result did not demonstrate a database-level race.

Verification:

- Every requirement was traced to a line in the brief or marked as an assumption.
- Every AI-proposed feature was kept only if it was required or small enough to fit the week of deadline.
- The constraint design was proven by the race test, not trusted from the design: [N] concurrent bookings at the last free pair produced exactly one 201.
