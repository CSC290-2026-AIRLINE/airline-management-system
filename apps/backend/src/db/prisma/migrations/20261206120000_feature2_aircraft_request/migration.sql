-- Feature 2: aircraft requests.

-- "Request aircraft": a scheduler asks for an aircraft, a fleet controller offers one or rejects, the scheduler accepts.
-- flight_aircraft_id is the flight's aircraft when a replacement was requested. Expiry is computed by the backend.
CREATE TABLE aircraft_request (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purpose             TEXT NOT NULL CHECK (purpose IN ('new_flight', 'replacement')),
  flight_id           UUID REFERENCES flight (id),          -- replacement only
  flight_aircraft_id  UUID,                                 -- replacement only; feature 9 (cross-module FK)
  route_id            UUID NOT NULL REFERENCES route (id),
  flight_number       TEXT NOT NULL,
  service_date        DATE NOT NULL,
  dep_at              TIMESTAMPTZ NOT NULL,
  arr_at              TIMESTAMPTZ NOT NULL,
  reason              TEXT[] NOT NULL DEFAULT '{}',
  note                TEXT,
  status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
                        'pending', 'offered', 'accepted', 'rejected', 'cancelled', 'expired')),
  offered_aircraft_id UUID,                                 -- feature 9 (cross-module FK)
  response_note       TEXT,
  requested_by        UUID NOT NULL REFERENCES staff (id),
  requested_at        TIMESTAMPTZ NOT NULL,
  responded_by        UUID REFERENCES staff (id),
  responded_at        TIMESTAMPTZ,
  CHECK (arr_at > dep_at),
  CHECK ((purpose = 'replacement') = (flight_id IS NOT NULL)),
  CHECK ((purpose = 'replacement') = (flight_aircraft_id IS NOT NULL)),
  CHECK (status NOT IN ('offered', 'accepted') OR offered_aircraft_id IS NOT NULL),
  CHECK (status NOT IN ('offered', 'accepted', 'rejected') OR responded_at IS NOT NULL),
  CHECK (status <> 'pending' OR (responded_at IS NULL AND offered_aircraft_id IS NULL))
);

-- One open request per flight number and service date.
CREATE UNIQUE INDEX aircraft_request_open_uq ON aircraft_request (flight_number, service_date)
  WHERE status IN ('pending', 'offered');
CREATE INDEX aircraft_request_requested_at_idx ON aircraft_request (requested_at);
CREATE INDEX aircraft_request_flight_idx ON aircraft_request (flight_id) WHERE flight_id IS NOT NULL;
CREATE INDEX aircraft_request_route_idx ON aircraft_request (route_id);

-- Cross-module foreign keys (feature 2 -> feature 9)
ALTER TABLE aircraft_request ADD CONSTRAINT aircraft_request_flight_aircraft_fk FOREIGN KEY (flight_aircraft_id) REFERENCES aircraft (id);
ALTER TABLE aircraft_request ADD CONSTRAINT aircraft_request_offered_aircraft_fk FOREIGN KEY (offered_aircraft_id) REFERENCES aircraft (id);
