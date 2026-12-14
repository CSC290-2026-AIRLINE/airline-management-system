-- Feature 2: close aircraft requests (who and when), and mark a new-flight request consumed by its confirmed flight.

ALTER TABLE aircraft_request
  ADD COLUMN resulting_flight_id UUID REFERENCES flight (id),
  ADD COLUMN closed_by           UUID REFERENCES staff (id),
  ADD COLUMN closed_at           TIMESTAMPTZ,
  ADD COLUMN updated_at          TIMESTAMPTZ NOT NULL DEFAULT now();

ALTER TABLE aircraft_request DROP CONSTRAINT aircraft_request_status_check;
ALTER TABLE aircraft_request ADD CONSTRAINT aircraft_request_status_check CHECK (status IN (
  'pending', 'offered', 'accepted', 'rejected', 'cancelled', 'expired', 'consumed'));

ALTER TABLE aircraft_request ADD CHECK ((responded_by IS NULL) = (responded_at IS NULL));
-- A request closed by the backend itself (expired, or the flight changed) has a time but no actor.
ALTER TABLE aircraft_request ADD CHECK (closed_by IS NULL OR closed_at IS NOT NULL);
ALTER TABLE aircraft_request ADD CHECK (status <> 'consumed' OR (purpose = 'new_flight' AND resulting_flight_id IS NOT NULL));
