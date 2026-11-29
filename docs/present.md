## Title

### Han Huynh, Development Manager, NAB Vietnam

14+ years delivering banking and fintech systems. I chose Scenario A because it has a real engineering problem: two resources must be booked together without ever double-booking, even under a race. It is also the kind of decision I normally facilitate for a team, so I made it myself, with AI as a partner, and proved it with tests.

Named as the Unified Service Scheduler. Node.js API and PostgreSQL. Client: OpenAPI and cURL.

---

## Booking rule

```mermaid
flowchart LR
  Req["Customer request<br/>vehicle, service type,<br/>dealership, start time"] --> Check["Bay and qualified technician<br/>both free for the whole duration"]
  Check --- Yes["yes"] --> App["Appointment<br/>customer, vehicle,<br/>technician, bay"]
  Check --- No["no"] --> Dec["Declined<br/>409"]
```

A customer can look up and cancel only their own appointment.

The same idempotency key returns the original confirmation.

---

## Assumptions

The brief left these open. Confirmed during design. From system design section 1.

- The customer does not choose the bay or the technician. Any qualified technician can work in any free bay.
- Every dealership is open 08:00–17:00 UTC, seven days a week.
- A booking is confirmed or rejected immediately. There is no pending state.
- `X-Customer-Id` scopes get and cancel. It is not sign-in.

---

## Architecture

```mermaid
flowchart LR
  C["Client: cURL, OpenAPI, test harness"] --> LB["Load balancer"]
  LB --> API1["API instance 1: Node.js, Express"]
  LB --> APIN["API instance N: Node.js, Express"]
  API1 --> P1["pg connection pool"]
  API1 --> Logs["Structured logs to stdout"]
  APIN --> Logs
  APIN --> PN["pg connection pool"]
  P1 --> PG[("PostgreSQL primary")]
  PN --> PG
  PG -. "future: streaming replication" .-> RR[("Read replica")]
```

The API keeps no booking state. One instance and one database are running. The load balancer, second instance, and replica need no code change.

---

## Exclusion constraints

```sql
CONSTRAINT appointment_no_bay_overlap
  EXCLUDE USING gist (bay_id WITH =, tstzrange(start_at, end_at) WITH &&)
  WHERE (status = 'CONFIRMED'),
CONSTRAINT appointment_no_technician_overlap
  EXCLUDE USING gist (technician_id WITH =, tstzrange(start_at, end_at) WITH &&)
  WHERE (status = 'CONFIRMED'),
CONSTRAINT appointment_no_vehicle_overlap
  EXCLUDE USING gist (vehicle_id WITH =, tstzrange(start_at, end_at) WITH &&)
  WHERE (status = 'CONFIRMED')
```

The search for a free pair is a guess. The insert is the proof.

A cancelled row sits outside the constraint, so cancel frees the bay, the technician, and the vehicle.

---

## Idempotency

```mermaid
erDiagram
  APPOINTMENT ||--o| IDEMPOTENCY_KEY : created_by
```

The appointment and the idempotency key commit in one transaction.

The same key and the same body return the stored reply, including after a cancel. A new booking after cancel needs a new key.

---

## Consistency

```mermaid
flowchart TD
  P1["POST /appointments"] --> PG[("PostgreSQL primary")]
  G1["GET /appointments/id"] --> PG
  C1["POST /appointments/id/cancel"] --> PG
  PU["Primary unreachable"] --> E503["503 UNAVAILABLE"]
  PG -.- DO["design only"] -.-> RR[("Read replica")]
  GA["GET /availability<br/>design only"] -.-> RR
```

Confirms and get-by-id stay on the primary. A future free-times list is the only read that may use a replica.

---

## Scale

```mermaid
flowchart LR
  A["Dealerships<br/>home region A"] --> PA[("Postgres cell A")]
  B["Dealerships<br/>home region B"] --> PB[("Postgres cell B")]
  PA --> P["Later: partition<br/>by dealership_id"]
  PB --> P
```

One database still decides for one dealership. The same exclusion constraint stays. The sizing numbers in section 7 were not load tested.

---

## Redis lock

```mermaid
flowchart TD
  Req["Booking request"] --> PG["PostgreSQL exclusion constraints<br/>built, one source of truth"]
  Req -.-> RL["Redis lock<br/>not used"]
  RL -.-> TTL["TTL, failover, and a second<br/>source of truth"]
```

If Redis is down, booking would need a new answer. Today the only dependency is Postgres, and the answer is 503.

---

## Code layers

```mermaid
flowchart TD
  M["Middleware: correlation id, logging, errors"] --> R["Routes: HTTP, validation, status codes"]
  R --> S["Booking service: business rules"]
  S --> Repo["Repositories: SQL only"]
  Repo --> DB[("PostgreSQL")]
```

Routes validate with zod. The booking service holds the rules. Repositories are the only SQL.

---

## Booking flow

```mermaid
sequenceDiagram
  participant Client
  participant API
  participant BS as Booking service
  participant DB as PostgreSQL

  Client->>API: POST /appointments with Idempotency-Key
  API->>API: Correlation id, validate header and body
  API->>BS: book(request)
  BS->>DB: Look up idempotency key

  alt Same key and same body
    DB-->>BS: Stored status and body
    API-->>Client: Original 201 and body
  else New key
    BS->>DB: BEGIN
    BS->>DB: Load rows, check hours and ownership
    BS->>DB: Find free bays and qualified technicians

    alt No free pair
      BS->>DB: ROLLBACK
      API-->>Client: 409 NO_CAPACITY
    else 40P01 during the reads
      BS->>DB: ROLLBACK
      BS->>BS: Retry from BEGIN, up to 3 times
    else Pair found
      BS->>DB: INSERT appointment and idempotency key

      alt Insert succeeds
        BS->>DB: COMMIT
        API-->>Client: 201 Created
      else 23P01 or 40P01
        BS->>DB: ROLLBACK
        BS->>BS: Retry from BEGIN, up to 3 times
        API-->>Client: 409 when retries run out
      end
    end
  end
```

---

## Tests

```mermaid
flowchart LR
  U["Unit tests<br/>no database<br/>booking rules"] --> T["npm test"]
  I["Integration tests<br/>real PostgreSQL<br/>exclusion constraints"] --> T
  R["Race test<br/>two bookings, last free pair<br/>exactly one 201"] --> T
```

---

## Known limitations

Two edge cases stay open on purpose.

- Corrupt gzip or deflate returns `500` instead of `400`.
- Invalid JSON and a missing idempotency key returns `400 INVALID_INPUT`.

Neither path can double-book an appointment.

---

## AI guidance

System-design standards the assistant had to follow. I made the decisions.

- ACID: one transaction. The appointment and the idempotency key commit together, or not at all.
- CAP: consistency over availability. One primary decides who holds a bay, a technician, or a vehicle.
- Fault tolerance: fail closed. Accept a booking only when the slot is proven free. The same key makes a retry safe.
- Scaling: a booking stays inside one dealership. Later, split by region, then by dealership, with the same constraint.
- Proof: exclusion constraints hold across instances. The race test shows exactly one booking wins.

---

## Application demonstration

curl.sh, Dealership A

```mermaid
flowchart LR
  A["Health and ready"] --> B["Book 09:00<br/>201"]
  B --> C["Same key<br/>same body"]
  C --> D["GET appointment"]
  D --> E["Cancel"]
  E --> F["New key<br/>new booking"]
```

---

## Application demonstration

race.sh, Dealership B: one bay, one oil technician

```mermaid
flowchart TD
  S["13:00 slot"] --> R1["Request 1, 201"]
  S --> R2["Request 2, 409 NO_CAPACITY"]
  S --> R3["Request 3, 409 NO_CAPACITY"]
  K["Same key, sent twice"] --> B["Both 201<br/>one appointment<br/>identical bodies"]
```

---

## Log line

- One request line: correlation id, method, route, status, duration
- One booking line: outcome, retries, and the same correlation id
- Outcomes: confirmed, idempotent replay, conflict, dependency failure, internal error

Example

```
{"level":30,"time":1795927277594,"pid":1,"hostname":"7f3424193de2","correlationId":"a37aad6a-c284-4ceb-a818-e7f7a5e23eaf","method":"POST","route":"/appointments","status":201,"durationMs":7.9,"msg":"request"}

{"level":30,"time":1795927277594,"pid":1,"hostname":"7f3424193de2","outcome":"confirmed","retries":0,"correlationId":"a37aad6a-c284-4ceb-a818-e7f7a5e23eaf","customerId":"60000000-0000-4000-8000-000000000001","vehicleId":"70000000-0000-4000-8000-000000000001","dealershipId":"10000000-0000-4000-8000-000000000001","serviceTypeId":"50000000-0000-4000-8000-000000000001","appointmentId":"d776ac0e-7bf8-409e-b2d2-e884ccb3a1ec","bayId":"20000000-0000-4000-8000-000000000001","technicianId":"30000000-0000-4000-8000-000000000001","msg":"booking outcome"}
```

---

## Lessons and challenges

**Technical**

- Concurrency: an exclusion constraint plus a short retry, not a lock.
- Idempotency: the stored reply commits with the appointment; `json`, not `jsonb`, so a replay is byte-identical.
- Plain SQL keeps the `23P01` error visible to the retry.

**AI**

- The AI drafts fast but misses hidden edge cases (UTC opening hours, deadlocks, same-key races). Tests caught them, not trust.
- An independent second review found seven gaps in my own design.
- Decisions stayed with me and are written down.

**Delivery**

- Biggest challenge: scope. I cut the availability list and per-dealership time zones to finish in a week.
- Known limitations were kept on purpose and documented as deliberate technical debt.

---

## What's next?

Design only. Not built.

- Regional cells: each dealership is written only to its home region
- Partition by dealership: a query and the constraint look at one dealership's partition, not the whole table.
- Read replica for the free-times list; confirms and get-by-id stay on the primary
- Archive old appointments
- PgBouncer: many API instances share a smaller connection pool.
- Separate case, a campaign or a large spike: rate-limit first. A waiting queue only if that is not enough.