-- Up Migration

CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE dealership (
  id uuid PRIMARY KEY,
  name text NOT NULL
);

CREATE TABLE bay (
  id uuid PRIMARY KEY,
  dealership_id uuid NOT NULL REFERENCES dealership,
  name text NOT NULL
);

CREATE TABLE technician (
  id uuid PRIMARY KEY,
  dealership_id uuid NOT NULL REFERENCES dealership,
  name text NOT NULL
);

CREATE TABLE qualification (
  id uuid PRIMARY KEY,
  code text NOT NULL UNIQUE
);

CREATE TABLE technician_qualification (
  technician_id uuid NOT NULL REFERENCES technician(id),
  qualification_id uuid NOT NULL REFERENCES qualification(id),
  PRIMARY KEY (technician_id, qualification_id)
);

CREATE TABLE service_type (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  duration_minutes integer NOT NULL CHECK (duration_minutes > 0),
  qualification_id uuid NOT NULL REFERENCES qualification
);

CREATE TABLE customer (
  id uuid PRIMARY KEY,
  name text NOT NULL
);

CREATE TABLE vehicle (
  id uuid PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES customer
);

ALTER TABLE bay ADD CONSTRAINT bay_id_dealership UNIQUE (id, dealership_id);
ALTER TABLE technician ADD CONSTRAINT technician_id_dealership UNIQUE (id, dealership_id);
ALTER TABLE vehicle ADD CONSTRAINT vehicle_id_customer UNIQUE (id, customer_id);

CREATE TABLE appointment (
  id uuid PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES customer(id),
  vehicle_id uuid NOT NULL,
  dealership_id uuid NOT NULL REFERENCES dealership(id),
  service_type_id uuid NOT NULL REFERENCES service_type(id),
  bay_id uuid NOT NULL,
  technician_id uuid NOT NULL,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('CONFIRMED', 'CANCELLED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_at > start_at),

  FOREIGN KEY (bay_id, dealership_id) REFERENCES bay (id, dealership_id),
  FOREIGN KEY (technician_id, dealership_id) REFERENCES technician (id, dealership_id),
  FOREIGN KEY (vehicle_id, customer_id) REFERENCES vehicle (id, customer_id),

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
  key text PRIMARY KEY,
  request_hash text NOT NULL,
  appointment_id uuid NOT NULL REFERENCES appointment(id),
  response_status smallint NOT NULL,
  response_body json NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idempotency_key_created_at ON idempotency_key (created_at);

-- Down Migration

DROP TABLE IF EXISTS idempotency_key;
DROP TABLE IF EXISTS appointment;
DROP TABLE IF EXISTS technician_qualification;
DROP TABLE IF EXISTS service_type;
DROP TABLE IF EXISTS vehicle;
DROP TABLE IF EXISTS technician;
DROP TABLE IF EXISTS bay;
DROP TABLE IF EXISTS customer;
DROP TABLE IF EXISTS qualification;
DROP TABLE IF EXISTS dealership;
