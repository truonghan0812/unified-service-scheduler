# Unified Service Scheduler

A REST API that books vehicle service appointments at dealerships.

A customer asks for a service type, a vehicle, a dealership, and a start time. The API confirms the booking only if a service bay and a technician qualified for that service are both free for the whole service duration.

A confirmed booking is stored as an appointment that links the customer, vehicle, bay, and technician.

PostgreSQL exclusion constraints guarantee that a bay, a technician, or a vehicle is never double-booked, even under concurrent requests.

Built with:

- Node.js 22
- TypeScript
- Express 5
- PostgreSQL 16

The client side is mocked with:

- An OpenAPI specification (`openapi/openapi.yaml`)
- cURL scripts (`examples/curl.sh` and `examples/race.sh`)

The architecture, data model, and design decisions are in [docs/system-design.md](docs/system-design.md).

## Prerequisites

- Node.js 22 and npm
- Docker with Docker Compose

## Build

```bash
npm ci
npm run build
```

`npm run build` compiles `src/` to `dist/`.

`npm run typecheck` checks both the application and the test code without emitting files.

## Run

```bash
docker compose up --build
```

This starts PostgreSQL 16 on port 5432 and the API on http://localhost:3000.

On first start, Postgres creates the `scheduler` database and an empty `scheduler_test` database.

The API container's entrypoint then:

1. Runs the migrations and loads the seed data into `scheduler`.
2. Does the same for `scheduler_test`.
3. Starts the server.

The seed (`db/seed.sql`) is safe to run repeatedly. It loads reference data only, with no appointments:

| Entity | Id | Notes |
| --- | --- | --- |
| Dealership A | `10000000-0000-4000-8000-000000000001` | Bay A1 `20000000-0000-4000-8000-000000000001`, Bay A2 `20000000-0000-4000-8000-000000000002`; Oil technician `30000000-0000-4000-8000-000000000001`, Brakes technician `30000000-0000-4000-8000-000000000002` |
| Dealership B | `10000000-0000-4000-8000-000000000002` | Bay B1 `20000000-0000-4000-8000-000000000003`; Oil technician `30000000-0000-4000-8000-000000000003` only |
| Oil change (90 min) | `50000000-0000-4000-8000-000000000001` | Needs the Oil qualification |
| Brake service (120 min) | `50000000-0000-4000-8000-000000000002` | Needs the Brakes qualification |
| Customer 1 | `60000000-0000-4000-8000-000000000001` | Owns vehicles `70000000-0000-4000-8000-000000000001` and `70000000-0000-4000-8000-000000000002` |
| Customer 2 | `60000000-0000-4000-8000-000000000002` | Owns vehicle `70000000-0000-4000-8000-000000000003` |

Opening hours are 08:00 to 17:00 UTC every day, and the whole service must fit inside them.

Logs are one JSON line per request on stdout (`docker compose logs api`).

Each booking also writes an outcome line (`confirmed`, `idempotent_replay`, `conflict`, `dependency_failure`, or `internal_error`).

## Test

```bash
docker compose up -d postgres
npm test
```

`npm test` runs the unit tests and then the integration tests. Unit tests need no database.

The integration tests run against real Postgres on `localhost:5432`:

- Their global setup migrates and seeds the `scheduler_test` database and points `DATABASE_URL` at it.
- Each test truncates only `appointment` and `idempotency_key` in `scheduler_test`.
- The app database `scheduler` is never touched.
- If Postgres is not running, the suite stops with a message telling you to run `docker compose up -d postgres`.

## Examples

With the stack running (`docker compose up --build`):

```bash
./examples/curl.sh
./examples/race.sh
```

- `curl.sh` walks through the API at dealership A:
  1. Health and readiness.
  2. Book an oil change at 09:00.
  3. Repeat the same request with the same `Idempotency-Key` and get a byte-identical reply.
  4. Get the appointment.
  5. Cancel it.
  6. Book the same slot again with a new key.
  7. Clean up: cancel the step 6 booking, so the 09:00 slot is free for the next run.
- `race.sh` fires concurrent requests at dealership B, which has one bay and one oil technician:
  - Three different bookings race for the 13:00 slot: exactly one gets `201` and two get `409 NO_CAPACITY`.
  - Then the same booking with the same key is sent twice at once: both get `201` for the same appointment, with byte-identical bodies.
  - Clean up: cancel every booking it created, even when a check fails, so both slots are free for the next run.

Both scripts need only bash and curl, accept `BASE_URL` (default `http://localhost:3000`), and exit non-zero if any reply is not the expected one.

If a slot is already taken by other bookings, clear the bookings and keep the reference data:

```bash
docker compose exec -T postgres psql -U scheduler -d scheduler -c 'TRUNCATE appointment, idempotency_key'
```

## API summary

| Method and path | Purpose |
| --- | --- |
| `POST /appointments` | Book. Requires `Idempotency-Key`. Returns `201` with the appointment. |
| `GET /appointments/{id}` | Get one of the caller's appointments. Requires `X-Customer-Id`. |
| `POST /appointments/{id}/cancel` | Cancel one of the caller's appointments. Requires `X-Customer-Id`. Cancelling twice returns the same record. |
| `GET /health` | Liveness. Does not touch the database. |
| `GET /ready` | Readiness. Runs `SELECT 1`; `503` if the database is unavailable. |

Booking body (unknown fields, including `endAt` or `bayId`, are rejected):

```json
{
  "customerId": "60000000-0000-4000-8000-000000000001",
  "vehicleId": "70000000-0000-4000-8000-000000000001",
  "dealershipId": "10000000-0000-4000-8000-000000000001",
  "serviceTypeId": "50000000-0000-4000-8000-000000000001",
  "startAt": "2026-11-28T09:00:00.000Z"
}
```

Headers:

- `Idempotency-Key` (booking): 1 to 255 characters.
  - The same key with the same body returns the original `201` reply byte for byte, even after a cancel.
  - The same key with a different body is `422 IDEMPOTENCY_KEY_REUSED`.
  - A refused booking saves no key, so the key can be reused.
- `X-Customer-Id` (get and cancel): a UUID. This scopes access to the caller's own appointments. It is not authentication. Another customer's appointment returns `404`.
- `X-Request-Id` (optional, any route): a correlation id that is echoed back and logged. If absent, the server generates one.

Every error uses one envelope:

```json
{ "error": { "code": "NO_CAPACITY", "message": "No free bay and qualified technician for the whole service" } }
```

The codes are:

- `400`: `MISSING_IDEMPOTENCY_KEY`, `INVALID_INPUT`, `OUTSIDE_HOURS`, `VEHICLE_NOT_OWNED`
- `404`: `NOT_FOUND`
- `409`: `NO_CAPACITY`, `VEHICLE_OVERLAP`
- `422`: `IDEMPOTENCY_KEY_REUSED`
- `500`: `INTERNAL_ERROR`
- `503`: `UNAVAILABLE`

The full contract, with examples for every response, is [openapi/openapi.yaml](openapi/openapi.yaml).

## Project layout

```text
src/
  http/            routes and zod request schemas
  booking/         booking, get, and cancel rules (no HTTP objects)
  repositories/    all SQL
  reference/       in-memory dealership cache
  domain/          opening hours, request hash, AppError
  db/              connection pool, transactions, database error mapping, seed runner
  middleware/      correlation id, request log, error handler
migrations/        schema, including the exclusion constraints
db/seed.sql        reference data
db/init/           creates scheduler_test on first Postgres start
test/unit/         rules against an in-memory store
test/integration/  HTTP and SQL against real Postgres
openapi/           API contract
examples/          curl.sh and race.sh
docs/              system design document
```

## What was left out

Only the backend is built.

Features the design document marks as design-only are not implemented. These include:

- Availability search and suggested times
- Sign-in
- Staff and reference-data APIs
- Per-dealership hours
- Notifications
- Rescheduling
- Idempotency-key cleanup
- Metrics
- Tracing
- Rate limiting
- Multiple instances or replicas

See [docs/system-design.md](docs/system-design.md): section 1 (Scope) and section 7 (Design only). Sections 9 and 10 cover the metrics and tracing design and the options that were deferred.

## Known limitations

These were found during review and left open on purpose. None of them can cause a double-booking or a wrong appointment.

- A request body with corrupt gzip or deflate compression returns `500 INTERNAL_ERROR` instead of `400`. The body parser's error for this case has no `type`, so the error handler does not recognise it as a client error.
- A booking with an invalid JSON body and no `Idempotency-Key` returns `400 INVALID_INPUT`, not `400 MISSING_IDEMPOTENCY_KEY`, because the body is parsed before the header is checked. Both are `400`.
- A duplicate idempotency key whose stored row cannot be found afterwards returns `500`. Postgres reports a duplicate key only after the other request has committed, so the lookup should always find it. This path would need the stored row to be deleted in between, and the app never deletes keys. It is a defensive fallback and matches the design document.

## AI collaboration

An AI assistant in Cursor was used to turn the system design into an implementation plan and to review that plan and the finished code. I decided what was built. How GenAI was used in the design phase is in [docs/system-design.md](docs/system-design.md), section 11.

### Guidance

The design document was the spec. The assistant drafted the implementation plan from it before any code was written. The scope stayed on the booking API, PostgreSQL exclusion constraints, and tests. Availability search, sign-in, metrics, and tracing were left out, as the design marks them.

### Verification

Booking rules are covered by unit tests that do not need a database, and by integration tests against real PostgreSQL. The race test books two vehicles at dealership B at the same time: one request is confirmed and the other is `409 NO_CAPACITY`. `npm test` runs both suites. `npm run typecheck` checks the application and the tests.

### Refinement

Reviews of the plan, before coding, corrected the race fixture, the single booking transaction, UTC opening hours, the technician qualification seed, and the database error mapping. A review of the finished code compared it with the brief and the design. The limitations above were kept because they do not double-book an appointment.

### Code quality

Zod checks the request at the edge. SQL stays in the repositories. The booking service has no HTTP types. One error handler maps failures to the shared error body. Overlap is enforced by the PostgreSQL exclusion constraints, and the integration tests run those constraints on a real database.
